import React, { useEffect, useRef, useState } from 'react';
import { Eye, Monitor, Save, Smartphone, X } from 'lucide-react';
import { api } from '../lib/api';
import type { ActRow } from '../types';

interface Props {
  onNotify: (msg: string, isErr?: boolean) => void;
}

export function ScenesPanel({ onNotify }: Props) {
  const [acts, setActs] = useState<ActRow[]>([]);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'mobile'>('desktop');
  const iframeRef = useRef<HTMLIFrameElement>(null);

  async function load() {
    setActs(await api<ActRow[]>('/admin/api/acts'));
  }

  useEffect(() => {
    load().catch((e) => onNotify(e.message, true));
  }, []);

  const previewAct = acts.find((a) => a.key === previewKey) || null;

  function postDraftToPreview(act: ActRow | null) {
    if (!act || !iframeRef.current?.contentWindow) return;
    iframeRef.current.contentWindow.postMessage(
      {
        type: 'ym:preview',
        act: {
          key: act.key,
          headline: act.headline,
          subcopy: act.subcopy,
          enabled: act.enabled === 1,
          lightingMood: act.lighting_mood || 'default'
        }
      },
      window.location.origin
    );
  }

  useEffect(() => {
    postDraftToPreview(previewAct);
  }, [previewAct?.headline, previewAct?.subcopy, previewAct?.enabled, previewAct?.lighting_mood, previewKey]);

  function updateField<K extends keyof ActRow>(key: string, field: K, val: ActRow[K]) {
    setActs((prev) => prev.map((a) => (a.key === key ? { ...a, [field]: val } : a)));
  }

  async function saveAct(act: ActRow) {
    setSavingKey(act.key);
    try {
      const updated = await api<ActRow>(`/admin/api/acts/${act.key}`, {
        method: 'PUT',
        body: JSON.stringify({
          enabled: act.lockEnabled ? 1 : act.enabled,
          headline: act.headline,
          subcopy: act.subcopy,
          lighting_mood: act.lighting_mood
        })
      });
      setActs((prev) => prev.map((a) => (a.key === updated.key ? updated : a)));
      onNotify(`${act.name} 已保存并立即生效`);
    } catch (err) {
      onNotify((err as Error).message, true);
    } finally {
      setSavingKey(null);
    }
  }

  const previewSrc = previewAct
    ? `/?preview=1&act=${previewAct.key}${previewDevice === 'mobile' ? '&device=mobile' : ''}`
    : '';

  return (
    <>
      <div className="compliance-banner">
        3D 导演台（五幕内容编排）：旧 2.5D 三层静态图已下线，所有幕次由实时 WebGL 2 场景与静态主页共同驱动。可在此编辑每幕启用状态、主标题、副文案，并通过预览通道查看未保存草稿（预览不计入访客统计）。
      </div>

      {acts.map((act) => (
        <div className="panel" key={act.key}>
          <div className="panel-head">
            <h3>
              {act.name} ({act.key})
            </h3>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setPreviewDevice('desktop');
                  setPreviewKey(act.key);
                }}
              >
                <Eye size={14} /> 预览此幕
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={savingKey === act.key}
                onClick={() => saveAct(act)}
              >
                <Save size={14} /> {savingKey === act.key ? '保存中...' : '保存此幕'}
              </button>
            </div>
          </div>

          <div className="switch-list" style={{ marginBottom: 14 }}>
            <label className="switch-row">
              <div>
                <strong>启用此幕</strong>
                <span>
                  {act.lockEnabled
                    ? '第 01 幕（片头）与第 05 幕（终幕）不可关闭'
                    : '关闭后前台 3D 导航会自动跳过此幕（静态主页仍受对应模块开关控制）'}
                </span>
              </div>
              <input
                type="checkbox"
                className="toggle"
                checked={act.lockEnabled ? true : act.enabled === 1}
                disabled={act.lockEnabled}
                onChange={(e) => updateField(act.key, 'enabled', e.target.checked ? 1 : 0)}
              />
            </label>
          </div>

          <div className="form-grid">
            <div className="field">
              <label>前台主标题</label>
              <input
                className="input"
                value={act.headline}
                onChange={(e) => updateField(act.key, 'headline', e.target.value)}
              />
            </div>
            <div className="field">
              <label>光照情绪预设</label>
              <select
                className="select"
                value={act.lighting_mood || 'default'}
                onChange={(e) => updateField(act.key, 'lighting_mood', e.target.value)}
              >
                {act.key === 'a1' ? (
                  <>
                    <option value="default">清晨暖阳（默认 · Dawn Sun）</option>
                    <option value="overcast">柔云天光（Soft Overcast）</option>
                    <option value="golden">暮金斜照（Golden Hour）</option>
                  </>
                ) : (
                  <option value="default">默认（各幕专属光照预设将在对应幕次工作包补充）</option>
                )}
              </select>
            </div>
            <div className="field full">
              <label>前台副文案</label>
              <textarea
                className="textarea"
                value={act.subcopy}
                onChange={(e) => updateField(act.key, 'subcopy', e.target.value)}
              />
            </div>
          </div>
        </div>
      ))}

      {previewAct && (
        <div
          className="preview-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={`预览 ${previewAct.name}`}
          onClick={(e) => {
            if (e.target === e.currentTarget) setPreviewKey(null);
          }}
        >
          <div className="preview-modal">
            <div className="preview-modal-head">
              <div>
                <strong>预览：{previewAct.name}</strong>
                <span className="status-muted" style={{ marginLeft: 10, fontSize: 12 }}>
                  支持草稿实时联动（?preview=1，不计访客统计）
                </span>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button
                  type="button"
                  className={`btn btn-sm${previewDevice === 'desktop' ? ' btn-primary' : ''}`}
                  onClick={() => setPreviewDevice('desktop')}
                >
                  <Monitor size={14} /> 桌面
                </button>
                <button
                  type="button"
                  className={`btn btn-sm${previewDevice === 'mobile' ? ' btn-primary' : ''}`}
                  onClick={() => setPreviewDevice('mobile')}
                >
                  <Smartphone size={14} /> 手机 390×844
                </button>
                <a className="btn btn-sm" href={previewSrc} target="_blank" rel="noreferrer">
                  新标签打开
                </a>
                <button type="button" className="btn btn-sm" onClick={() => setPreviewKey(null)} aria-label="关闭预览">
                  <X size={14} />
                </button>
              </div>
            </div>
            <div className={`preview-modal-stage ${previewDevice === 'mobile' ? 'is-mobile' : ''}`}>
              <iframe
                ref={iframeRef}
                key={`${previewAct.key}-${previewDevice}`}
                src={previewSrc}
                title={`预览 ${previewAct.name}`}
                className="preview-iframe"
                onLoad={() => postDraftToPreview(previewAct)}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
