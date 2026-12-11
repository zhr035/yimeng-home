import React, { useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { uploadImage } from '../lib/api';

interface Props {
  label: string;
  value: string;
  onChange: (url: string) => void;
  placeholder?: string;
  widePreview?: boolean;
  onError?: (msg: string) => void;
}

export function ImageField({ label, value, onChange, placeholder, widePreview, onError }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const res = await uploadImage(file);
      onChange(res.url);
    } catch (err) {
      onError?.((err as Error).message || '图片上传失败');
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  return (
    <div className="field">
      <label>{label}</label>
      <div className="inline-upload">
        {value ? (
          <img
            src={value}
            alt={label}
            className={widePreview ? 'layer-thumb' : 'thumb-preview'}
          />
        ) : null}
        <input
          className="input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder || '/uploads/... 或 https://...'}
        />
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={handleFile}
        />
        <button
          type="button"
          className="btn btn-sm"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
        >
          <Upload size={14} />
          {uploading ? '上传中' : '上传'}
        </button>
      </div>
    </div>
  );
}
