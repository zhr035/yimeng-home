import React, { useState, useEffect } from 'react';
import { Save } from 'lucide-react';
import { ImageField } from '../components/ImageField';

interface ConfigProps {
  config: Record<string, string>;
  onSave: (patch: Record<string, unknown>) => Promise<void>;
  onError: (msg: string) => void;
}

export function SiteConfigPanel({ config, onSave, onError }: ConfigProps) {
  const [form, setForm] = useState(config);
  const [saving, setSaving] = useState(false);

  useEffect(() => setForm(config), [config]);

  const set = (k: string, v: string) => setForm((p) => ({ ...p, [k]: v }));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave({
        site_title: form.site_title,
        site_subtitle: form.site_subtitle,
        keywords: form.keywords,
        description: form.description,
        favicon_url: form.favicon_url,
        site_enabled: form.site_enabled === '1',
        maintenance_notice: form.maintenance_notice,
        icp_number: form.icp_number,
        icp_url: form.icp_url,
        police_number: form.police_number,
        police_code: form.police_code,
        launch_date: form.launch_date,
        copyright_holder: form.copyright_holder,
        loader_enabled: form.loader_enabled === '1',
        quality_cap: form.quality_cap || 'auto'
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <div className="panel">
        <div className="panel-head">
          <h3>基础信息与 SEO</h3>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>网站标题</label>
            <input className="input" value={form.site_title || ''} onChange={(e) => set('site_title', e.target.value)} />
          </div>
          <div className="field">
            <label>站点副标题</label>
            <input className="input" value={form.site_subtitle || ''} onChange={(e) => set('site_subtitle', e.target.value)} />
          </div>
          <div className="field">
            <label>SEO 关键词</label>
            <input className="input" value={form.keywords || ''} onChange={(e) => set('keywords', e.target.value)} />
          </div>
          <ImageField
            label="网站图标 (Favicon)"
            value={form.favicon_url || ''}
            onChange={(url) => set('favicon_url', url)}
            onError={onError}
          />
          <div className="field full">
            <label>站点描述</label>
            <textarea className="textarea" value={form.description || ''} onChange={(e) => set('description', e.target.value)} />
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h3>备案与版权信息</h3>
        </div>
        <p className="panel-note">
          备案号会直接注入服务端首屏 HTML 与页脚，公安备案号留空时自动隐藏，过审后填写立即显示并自动链接全国互联网安全管理服务平台。
        </p>
        <div className="form-grid">
          <div className="field">
            <label>ICP 备案号</label>
            <input className="input" value={form.icp_number || ''} onChange={(e) => set('icp_number', e.target.value)} placeholder="如：新ICP备2026009182号-2" />
          </div>
          <div className="field">
            <label>ICP 备案链接</label>
            <input className="input" value={form.icp_url || ''} onChange={(e) => set('icp_url', e.target.value)} />
          </div>
          <div className="field">
            <label>公安联网备案号（过审后填写）</label>
            <input className="input" value={form.police_number || ''} onChange={(e) => set('police_number', e.target.value)} placeholder="留空则暂不显示" />
          </div>
          <div className="field">
            <label>公安备案纯数字编号（用于跳转参数）</label>
            <input className="input" value={form.police_code || ''} onChange={(e) => set('police_code', e.target.value)} placeholder="如：65310102653402" />
          </div>
          <div className="field">
            <label>建站日期</label>
            <input className="input" type="date" value={form.launch_date || ''} onChange={(e) => set('launch_date', e.target.value)} />
          </div>
          <div className="field">
            <label>版权归属名称</label>
            <input className="input" value={form.copyright_holder || ''} onChange={(e) => set('copyright_holder', e.target.value)} />
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h3>动效与访问状态</h3>
        </div>
        <div className="switch-list" style={{ marginBottom: 16 }}>
          <label className="switch-row">
            <div>
              <strong>站点对外开放</strong>
              <span>关闭后前台将展示简洁维护提示与合规备案页脚</span>
            </div>
            <input
              type="checkbox"
              className="toggle"
              checked={form.site_enabled !== '0'}
              onChange={(e) => set('site_enabled', e.target.checked ? '1' : '0')}
            />
          </label>
          <label className="switch-row">
            <div>
              <strong>3D 场景平滑淡入过渡</strong>
              <span>静态主页始终首字节直出，WebGL 就绪后在其上平滑淡入</span>
            </div>
            <input
              type="checkbox"
              className="toggle"
              checked={form.loader_enabled !== '0'}
              onChange={(e) => set('loader_enabled', e.target.checked ? '1' : '0')}
            />
          </label>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>前台画质上限 (quality_cap)</label>
            <select
              className="select"
              value={form.quality_cap || 'auto'}
              onChange={(e) => set('quality_cap', e.target.value)}
            >
              <option value="auto">自动分档（推荐）</option>
              <option value="high">高画质（HIGH）</option>
              <option value="low">轻量 3D（LOW）</option>
              <option value="static">仅静态主页（STATIC，不启动 3D）</option>
            </select>
          </div>
          <div className="field">
            <label>维护模式公告文案</label>
            <input
              className="input"
              value={form.maintenance_notice || ''}
              onChange={(e) => set('maintenance_notice', e.target.value)}
            />
          </div>
        </div>
        <div className="actions-row">
          <button type="submit" className="btn btn-primary" disabled={saving}>
            <Save size={15} /> {saving ? '保存中...' : '保存基础与备案配置'}
          </button>
        </div>
      </div>
    </form>
  );
}

export function ProfilePanel({ config, onSave, onError }: ConfigProps) {
  const [form, setForm] = useState(config);
  const [mottosText, setMottosText] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setForm(config);
    try {
      const arr = JSON.parse(config.mottos_json || '[]');
      setMottosText(Array.isArray(arr) ? arr.join('\n') : '');
    } catch {
      setMottosText('');
    }
  }, [config]);

  const set = (k: string, v: string) => setForm((p) => ({ ...p, [k]: v }));

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const mottos = mottosText.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
      await onSave({
        profile_name: form.profile_name,
        profile_en: form.profile_en,
        cover_title: form.cover_title,
        avatar_url: form.avatar_url,
        location: form.location,
        role_line: form.role_line,
        about_title: form.about_title,
        about_content: form.about_content,
        mottos
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <div className="panel">
        <div className="panel-head">
          <h3>个人名片与首屏主标</h3>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>个人昵称</label>
            <input className="input" value={form.profile_name || ''} onChange={(e) => set('profile_name', e.target.value)} />
          </div>
          <div className="field">
            <label>英文标识</label>
            <input className="input" value={form.profile_en || ''} onChange={(e) => set('profile_en', e.target.value)} />
          </div>
          <div className="field">
            <label>首屏主标题（建议 2–4 字，第 01 幕缺省标题）</label>
            <input className="input" value={form.cover_title || ''} onChange={(e) => set('cover_title', e.target.value)} />
          </div>
          <ImageField
            label="个人头像"
            value={form.avatar_url || ''}
            onChange={(url) => set('avatar_url', url)}
            onError={onError}
          />
          <div className="field">
            <label>所在城市</label>
            <input className="input" value={form.location || ''} onChange={(e) => set('location', e.target.value)} />
          </div>
          <div className="field">
            <label>身份简述</label>
            <input className="input" value={form.role_line || ''} onChange={(e) => set('role_line', e.target.value)} />
          </div>
          <div className="field full">
            <label>个性宣言 / 座右铭（每行一条，首条显示在开屏下方）</label>
            <textarea className="textarea" value={mottosText} onChange={(e) => setMottosText(e.target.value)} />
          </div>
          <div className="field full">
            <label>个人简介标题</label>
            <input className="input" value={form.about_title || ''} onChange={(e) => set('about_title', e.target.value)} />
          </div>
          <div className="field full">
            <label>个人简介正文</label>
            <textarea className="textarea" value={form.about_content || ''} onChange={(e) => set('about_content', e.target.value)} />
          </div>
        </div>
        <div className="actions-row">
          <button type="submit" className="btn btn-primary" disabled={saving}>
            <Save size={15} /> {saving ? '保存中...' : '保存个人资料'}
          </button>
        </div>
      </div>
    </form>
  );
}
