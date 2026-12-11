import React, { useEffect, useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { ImageField } from '../components/ImageField';
import type { SiteRow } from '../types';

interface Props {
  config: Record<string, string>;
  onSaveConfig: (patch: Record<string, unknown>) => Promise<void>;
  onNotify: (msg: string, isErr?: boolean) => void;
}

const EMPTY_SITE: Omit<SiteRow, 'id'> = {
  name: '',
  subtitle: '',
  description: '',
  url: 'https://',
  icon_url: '/assets/brand/yimeng-avatar.png',
  sort_order: 10,
  enabled: 1
};

export function SitesPanel({ config, onSaveConfig, onNotify }: Props) {
  const [title, setTitle] = useState(config.sites_title || '');
  const [subtitle, setSubtitle] = useState(config.sites_subtitle || '');
  const [sites, setSites] = useState<SiteRow[]>([]);
  const [draft, setDraft] = useState<Omit<SiteRow, 'id'>>(EMPTY_SITE);
  const [editId, setEditId] = useState<number | null>(null);

  useEffect(() => {
    setTitle(config.sites_title || '');
    setSubtitle(config.sites_subtitle || '');
  }, [config]);

  async function load() {
    try {
      setSites(await api<SiteRow[]>('/admin/api/sites'));
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  useEffect(() => { load(); }, []);

  async function saveHeading(e: React.FormEvent) {
    e.preventDefault();
    await onSaveConfig({ sites_title: title, sites_subtitle: subtitle });
  }

  async function submitSite(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (editId !== null) {
        await api(`/admin/api/sites/${editId}`, { method: 'PUT', body: JSON.stringify(draft) });
        onNotify('站点已更新');
      } else {
        await api('/admin/api/sites', { method: 'POST', body: JSON.stringify(draft) });
        onNotify('站点已添加');
      }
      setEditId(null);
      setDraft(EMPTY_SITE);
      await load();
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  async function remove(id: number) {
    try {
      await api(`/admin/api/sites/${id}`, { method: 'DELETE' });
      onNotify('已删除站点');
      await load();
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  return (
    <>
      <div className="compliance-banner">
        备案合规提示：公开空间仅建议展示可公开访问的个人博客与作品展厅（如 blog.zhr035.com、show.zhr035.com），请勿添加裸 IP 端口、网盘或内部管理后台链接。
      </div>

      <form className="panel" onSubmit={saveHeading}>
        <div className="panel-head">
          <h3>模块标题文案</h3>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>板块标题</label>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="field">
            <label>板块副说明</label>
            <input className="input" value={subtitle} onChange={(e) => setSubtitle(e.target.value)} />
          </div>
        </div>
        <div className="actions-row">
          <button type="submit" className="btn btn-primary"><Save size={15} /> 保存板块文案</button>
        </div>
      </form>

      <div className="panel">
        <div className="panel-head">
          <h3>旗下空间列表</h3>
        </div>
        <form onSubmit={submitSite} style={{ marginBottom: 22 }}>
          <div className="form-grid">
            <div className="field">
              <label>站点名称</label>
              <input className="input" required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="如：忆梦博客" />
            </div>
            <div className="field">
              <label>域名简写 / 副标</label>
              <input className="input" value={draft.subtitle} onChange={(e) => setDraft({ ...draft, subtitle: e.target.value })} placeholder="如：blog.zhr035.com" />
            </div>
            <div className="field">
              <label>访问地址 (https://)</label>
              <input className="input" required value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} placeholder="https://blog.zhr035.com" />
            </div>
            <div className="field">
              <label>排序（越小越靠前）</label>
              <input className="input" type="number" value={draft.sort_order} onChange={(e) => setDraft({ ...draft, sort_order: Number(e.target.value) })} />
            </div>
            <div className="field full">
              <label>一句话介绍</label>
              <input className="input" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </div>
            <div className="field full">
              <ImageField
                label="站点图标 / 缩略图"
                value={draft.icon_url}
                onChange={(url) => setDraft({ ...draft, icon_url: url })}
                onError={(m) => onNotify(m, true)}
              />
            </div>
          </div>
          <div className="actions-row">
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '0.85rem' }}>
              <input type="checkbox" className="toggle" checked={draft.enabled === 1} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked ? 1 : 0 })} />
              对外显示
            </label>
            <button type="submit" className="btn btn-primary">
              <Plus size={15} /> {editId !== null ? '更新站点' : '新增站点'}
            </button>
            {editId !== null && (
              <button type="button" className="btn" onClick={() => { setEditId(null); setDraft(EMPTY_SITE); }}>
                取消编辑
              </button>
            )}
          </div>
        </form>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>排序</th>
                <th>名称</th>
                <th>链接</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {sites.map((s) => (
                <tr key={s.id}>
                  <td>{s.sort_order}</td>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      {s.icon_url ? <img src={s.icon_url} alt={s.name} className="thumb-preview" style={{ width: 28, height: 28 }} /> : null}
                      <div>
                        <div>{s.name}</div>
                        <div className="status-muted" style={{ fontSize: 12 }}>{s.description}</div>
                      </div>
                    </div>
                  </td>
                  <td><a href={s.url} target="_blank" rel="noreferrer">{s.url}</a></td>
                  <td className={s.enabled ? 'status-ok' : 'status-muted'}>{s.enabled ? '显示' : '隐藏'}</td>
                  <td style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setEditId(s.id);
                        setDraft({
                          name: s.name,
                          subtitle: s.subtitle,
                          description: s.description,
                          url: s.url,
                          icon_url: s.icon_url,
                          sort_order: s.sort_order,
                          enabled: s.enabled
                        });
                      }}
                    >
                      编辑
                    </button>
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => remove(s.id)}>
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
