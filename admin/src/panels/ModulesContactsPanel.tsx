import React, { useEffect, useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { ImageField } from '../components/ImageField';
import type { ContactRow } from '../types';

interface Props {
  config: Record<string, string>;
  onSaveConfig: (patch: Record<string, unknown>) => Promise<void>;
  onNotify: (msg: string, isErr?: boolean) => void;
}

const EMPTY_CONTACT: Omit<ContactRow, 'id'> = {
  label: '',
  value: '',
  url: '',
  icon_type: 'link',
  action_type: 'link',
  qr_url: '',
  sort_order: 10,
  enabled: 1
};

export function ModulesContactsPanel({ config, onSaveConfig, onNotify }: Props) {
  const [mods, setMods] = useState(config);
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [draft, setDraft] = useState<Omit<ContactRow, 'id'>>(EMPTY_CONTACT);
  const [editId, setEditId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => setMods(config), [config]);

  async function loadContacts() {
    try {
      const rows = await api<ContactRow[]>('/admin/api/contacts');
      setContacts(rows);
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  useEffect(() => { loadContacts(); }, []);

  async function saveModules(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveConfig({
        show_about: mods.show_about !== '0',
        show_quote: mods.show_quote !== '0',
        show_sites: mods.show_sites !== '0',
        show_lifestyle: mods.show_lifestyle !== '0',
        show_friends: mods.show_friends === '1',
        show_sponsor: mods.show_sponsor === '1',
        enable_custom_code: mods.enable_custom_code === '1',
        contact_title: mods.contact_title,
        contact_subtitle: mods.contact_subtitle
      });
    } finally {
      setSaving(false);
    }
  }

  async function submitContact(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (editId !== null) {
        await api(`/admin/api/contacts/${editId}`, { method: 'PUT', body: JSON.stringify(draft) });
        onNotify('联系入口已更新');
      } else {
        await api('/admin/api/contacts', { method: 'POST', body: JSON.stringify(draft) });
        onNotify('联系入口已新增');
      }
      setDraft(EMPTY_CONTACT);
      setEditId(null);
      await loadContacts();
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  async function removeContact(id: number) {
    try {
      await api(`/admin/api/contacts/${id}`, { method: 'DELETE' });
      onNotify('已删除联系入口');
      await loadContacts();
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  const toggle = (k: string) =>
    setMods((p) => ({ ...p, [k]: p[k] === '1' ? '0' : '1' }));

  return (
    <>
      <form className="panel" onSubmit={saveModules}>
        <div className="panel-head">
          <h3>首页内容模块总开关</h3>
        </div>
        <div className="switch-list" style={{ marginBottom: 18 }}>
          <label className="switch-row">
            <div>
              <strong>个人简介模块 · 影响第 03 幕（简介区）与静态主页</strong>
              <span>控制头像、城市、身份与简介正文；与“日常与志趣”均关闭时自动跳过第 03 幕</span>
            </div>
            <input type="checkbox" className="toggle" checked={mods.show_about !== '0'} onChange={() => toggle('show_about')} />
          </label>
          <label className="switch-row">
            <div>
              <strong>本地每日一言模块 · 影响第 01 幕（每日一句）与静态主页</strong>
              <span>纯本地语录库驱动，关闭后第 01 幕仅展示主标题与首条座右铭</span>
            </div>
            <input type="checkbox" className="toggle" checked={mods.show_quote !== '0'} onChange={() => toggle('show_quote')} />
          </label>
          <label className="switch-row">
            <div>
              <strong>旗下公开空间模块 · 影响第 02 幕（整幕）与静态主页</strong>
              <span>展示忆梦博客、忆梦 SHOW 等全部启用站点（无数量上限）；关闭后跳过第 02 幕</span>
            </div>
            <input type="checkbox" className="toggle" checked={mods.show_sites !== '0'} onChange={() => toggle('show_sites')} />
          </label>
          <label className="switch-row">
            <div>
              <strong>日常节律与志趣模块 · 影响第 03 幕（多米诺区）与静态主页</strong>
              <span>控制日常节律与技术/审美志趣；与“个人简介”均关闭时自动跳过第 03 幕</span>
            </div>
            <input type="checkbox" className="toggle" checked={mods.show_lifestyle !== '0'} onChange={() => toggle('show_lifestyle')} />
          </label>
          <label className="switch-row">
            <div>
              <strong>友情链接模块 · 影响第 04 幕（友链铭牌组）与静态主页</strong>
              <span>仅展示后台审核后的友链，不提供任何前台公开投稿表单</span>
            </div>
            <input type="checkbox" className="toggle" checked={mods.show_friends === '1'} onChange={() => toggle('show_friends')} />
          </label>
          <label className="switch-row">
            <div>
              <strong>赞赏支持模块 · 影响第 04 幕（赞赏铭牌组）与静态主页</strong>
              <span>默认关闭，开启后展示自托管静态赞赏二维码与致谢名单</span>
            </div>
            <input type="checkbox" className="toggle" checked={mods.show_sponsor === '1'} onChange={() => toggle('show_sponsor')} />
          </label>
          <label className="switch-row">
            <div>
              <strong>自定义代码注入开关 · 影响全站 HTML 与 CSP 安全策略</strong>
              <span>开启后首页将放宽 Content-Security-Policy 以允许自定义脚本执行，公安备案审核期建议关闭</span>
            </div>
            <input type="checkbox" className="toggle" checked={mods.enable_custom_code === '1'} onChange={() => toggle('enable_custom_code')} />
          </label>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>联系板块标题</label>
            <input className="input" value={mods.contact_title || ''} onChange={(e) => setMods((p) => ({ ...p, contact_title: e.target.value }))} />
          </div>
          <div className="field">
            <label>联系板块说明</label>
            <input className="input" value={mods.contact_subtitle || ''} onChange={(e) => setMods((p) => ({ ...p, contact_subtitle: e.target.value }))} />
          </div>
        </div>

        <div className="actions-row">
          <button type="submit" className="btn btn-primary" disabled={saving}>
            <Save size={15} /> {saving ? '保存中...' : '保存模块开关'}
          </button>
        </div>
      </form>

      <div className="panel">
        <div className="panel-head">
          <h3>联系入口管理（QQ / 邮箱 / GitHub / 微信二维码）</h3>
        </div>
        <form onSubmit={submitContact} style={{ marginBottom: 20 }}>
          <div className="form-grid cols-3">
            <div className="field">
              <label>显示名称</label>
              <input className="input" required value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} placeholder="如：电子邮箱 / 微信" />
            </div>
            <div className="field">
              <label>展示值 / 复制文本</label>
              <input className="input" value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} placeholder="如：3478569128@qq.com" />
            </div>
            <div className="field">
              <label>跳转链接（可选）</label>
              <input className="input" value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} placeholder="mailto:... 或 https://..." />
            </div>
            <div className="field">
              <label>图标类型</label>
              <select className="select" value={draft.icon_type} onChange={(e) => setDraft({ ...draft, icon_type: e.target.value as ContactRow['icon_type'] })}>
                <option value="email">邮箱</option>
                <option value="qq">QQ</option>
                <option value="wechat">微信</option>
                <option value="github">GitHub</option>
                <option value="bilibili">Bilibili</option>
                <option value="telegram">Telegram</option>
                <option value="link">通用链接</option>
              </select>
            </div>
            <div className="field">
              <label>点击交互</label>
              <select className="select" value={draft.action_type} onChange={(e) => setDraft({ ...draft, action_type: e.target.value as ContactRow['action_type'] })}>
                <option value="copy_and_link">一键复制 + 打开链接</option>
                <option value="copy">仅一键复制</option>
                <option value="link">直接打开链接</option>
                <option value="qr">弹出二维码图片</option>
              </select>
            </div>
            <div className="field">
              <label>排序（越小越靠前）</label>
              <input className="input" type="number" value={draft.sort_order} onChange={(e) => setDraft({ ...draft, sort_order: Number(e.target.value) })} />
            </div>
            <div className="field full">
              <ImageField
                label="二维码弹窗图片（仅「弹出二维码」模式需要）"
                value={draft.qr_url}
                onChange={(url) => setDraft({ ...draft, qr_url: url })}
                onError={(m) => onNotify(m, true)}
              />
            </div>
          </div>
          <div className="actions-row">
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '0.85rem' }}>
              <input type="checkbox" className="toggle" checked={draft.enabled === 1} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked ? 1 : 0 })} />
              启用显示
            </label>
            <button type="submit" className="btn btn-primary">
              <Plus size={15} /> {editId !== null ? '更新此联系项' : '新增联系入口'}
            </button>
            {editId !== null && (
              <button type="button" className="btn" onClick={() => { setEditId(null); setDraft(EMPTY_CONTACT); }}>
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
                <th>内容</th>
                <th>交互方式</th>
                <th>状态</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {contacts.map((c) => (
                <tr key={c.id}>
                  <td>{c.sort_order}</td>
                  <td>{c.label}</td>
                  <td>{c.value || c.url || '二维码'}</td>
                  <td>{c.action_type}</td>
                  <td className={c.enabled ? 'status-ok' : 'status-muted'}>{c.enabled ? '显示' : '隐藏'}</td>
                  <td style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setEditId(c.id);
                        setDraft({
                          label: c.label,
                          value: c.value,
                          url: c.url,
                          icon_type: c.icon_type,
                          action_type: c.action_type,
                          qr_url: c.qr_url,
                          sort_order: c.sort_order,
                          enabled: c.enabled
                        });
                      }}
                    >
                      编辑
                    </button>
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => removeContact(c.id)}>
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
