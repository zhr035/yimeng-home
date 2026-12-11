import zlib from 'node:zlib';

const COMPRESSIBLE_RE =
  /^(?:text\/|application\/(?:javascript|ecmascript|json|xml|xhtml\+xml|manifest\+json)|image\/svg\+xml)|(?:\+(?:json|xml))(?:;|$)/i;

const MIN_BYTES = 1024;

/**
 * Negotiate best supported compression encoding (`br` preferred over `gzip`).
 * @param {string} header
 * @returns {'br' | 'gzip' | null}
 */
function negotiateEncoding(header) {
  if (!header) return null;
  const parts = String(header)
    .toLowerCase()
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

  let brQ = -1;
  let gzipQ = -1;
  for (const part of parts) {
    const [enc, ...params] = part.split(';').map((s) => s.trim());
    let q = 1;
    for (const param of params) {
      if (param.startsWith('q=')) {
        const parsed = Number(param.slice(2));
        if (Number.isFinite(parsed)) q = parsed;
      }
    }
    if (enc === 'br') brQ = q;
    else if (enc === 'gzip') gzipQ = q;
  }

  if (brQ > 0 && brQ >= gzipQ) return 'br';
  if (gzipQ > 0) return 'gzip';
  if (brQ > 0) return 'br';
  return null;
}

/**
 * Append `Accept-Encoding` to `Vary` header without duplicating.
 * @param {import('express').Response} res
 */
function appendVaryAcceptEncoding(res) {
  const existing = res.getHeader('Vary');
  if (!existing) {
    res.setHeader('Vary', 'Accept-Encoding');
    return;
  }
  const str = Array.isArray(existing) ? existing.join(', ') : String(existing);
  if (!/\baccept-encoding\b/i.test(str)) {
    res.setHeader('Vary', `${str}, Accept-Encoding`);
  }
}

/**
 * Zero-dependency Express middleware supporting both Brotli (`br`) and Gzip (`gzip`) via `node:zlib`.
 * Handles both buffered `res.send`/`res.json` and piped `express.static` streams with full backpressure propagation.
 */
export function createCompressionMiddleware() {
  return function compressionMiddleware(req, res, next) {
    if (req.method === 'HEAD' || req.headers.range) {
      return next();
    }

    const encoding = negotiateEncoding(String(req.headers['accept-encoding'] || ''));
    if (!encoding) {
      return next();
    }

    const origWrite = res.write.bind(res);
    const origEnd = res.end.bind(res);
    const origFlush = typeof res.flush === 'function' ? res.flush.bind(res) : null;

    /** @type {import('node:zlib').BrotliCompress | import('node:zlib').Gzip | null} */
    let stream = null;
    let decided = false;
    let passthrough = false;
    let waitingSocketDrain = false;
    let emittingProxyDrain = false;

    function shouldCompress(singleChunkLen) {
      if (res.statusCode === 204 || res.statusCode === 206 || res.statusCode === 304) return false;
      if (res.getHeader('Content-Encoding')) return false;

      const cc = String(res.getHeader('Cache-Control') || '');
      if (/\bno-transform\b/i.test(cc)) return false;

      const ct = String(res.getHeader('Content-Type') || '');
      if (!COMPRESSIBLE_RE.test(ct)) return false;

      const clRaw = res.getHeader('Content-Length');
      if (clRaw !== undefined) {
        const cl = Number(clRaw);
        if (Number.isFinite(cl) && cl < MIN_BYTES) return false;
      } else if (singleChunkLen !== null && singleChunkLen < MIN_BYTES) {
        return false;
      }

      return true;
    }

    function initStream(singleChunkLen) {
      if (decided) return;
      decided = true;

      if (!shouldCompress(singleChunkLen)) {
        passthrough = true;
        return;
      }

      appendVaryAcceptEncoding(res);
      res.removeHeader('Content-Length');

      // Weaken strong ETag when transforming representation (RFC 9110 §8.8.3)
      const etag = res.getHeader('ETag');
      if (typeof etag === 'string' && etag.length > 0 && !etag.startsWith('W/')) {
        res.setHeader('ETag', `W/${etag}`);
      }
      res.setHeader('Content-Encoding', encoding);

      stream =
        encoding === 'br'
          ? zlib.createBrotliCompress({
              params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
              },
            })
          : zlib.createGzip({ level: 6 });

      stream.on('data', (chunk) => {
        if (!origWrite(chunk) && stream) {
          waitingSocketDrain = true;
          stream.pause();
          const onSocketDrain = () => {
            if (emittingProxyDrain) return;
            res.removeListener('drain', onSocketDrain);
            waitingSocketDrain = false;
            if (stream) stream.resume();
          };
          res.on('drain', onSocketDrain);
        }
      });

      stream.on('drain', () => {
        if (!waitingSocketDrain) {
          emittingProxyDrain = true;
          res.emit('drain');
          emittingProxyDrain = false;
        }
      });

      stream.on('end', () => {
        origEnd();
      });

      stream.on('error', () => {
        if (!res.writableEnded) origEnd();
      });

      res.once('close', () => {
        if (stream && !stream.destroyed) {
          stream.destroy();
        }
      });
    }

    res.write = function wrappedWrite(chunk, encodingOrCb, cb) {
      initStream(null);
      if (passthrough || !stream) {
        return origWrite(chunk, encodingOrCb, cb);
      }
      return stream.write(chunk, encodingOrCb, cb);
    };

    res.end = function wrappedEnd(chunk, encodingOrCb, cb) {
      if (typeof chunk === 'function') {
        cb = chunk;
        chunk = undefined;
        encodingOrCb = undefined;
      } else if (typeof encodingOrCb === 'function') {
        cb = encodingOrCb;
        encodingOrCb = undefined;
      }

      let singleLen = null;
      if (!decided) {
        if (chunk === undefined || chunk === null) {
          singleLen = 0;
        } else if (Buffer.isBuffer(chunk)) {
          singleLen = chunk.length;
        } else {
          singleLen = Buffer.byteLength(
            String(chunk),
            typeof encodingOrCb === 'string' ? encodingOrCb : 'utf8'
          );
        }
      }

      initStream(singleLen);
      if (passthrough || !stream) {
        return origEnd(chunk, encodingOrCb, cb);
      }

      if (cb) res.once('finish', cb);
      if (chunk !== undefined && chunk !== null) {
        stream.end(chunk, encodingOrCb);
      } else {
        stream.end();
      }
      return res;
    };

    if (origFlush) {
      res.flush = function wrappedFlush() {
        if (stream && typeof stream.flush === 'function') {
          stream.flush();
        }
        origFlush();
      };
    }

    next();
  };
}
