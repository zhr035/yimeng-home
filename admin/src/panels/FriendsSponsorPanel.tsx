import React, { useEffect, useState } from 'react';
import { Plus, Save, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { ImageField } from '../components/ImageField';
import type { FriendRow, SponsorRow } from '../types';

interface Props {
  config: Record<string, string>;
  onSaveConfig: (patch: Record<string, unknown>) => Promise<void>;
  onNotify: (msg: string, isErr?: boolean) => void;
}

const EMPTY_FRIEND: Omit<FriendRow, 'id' | 'created_at'> = {
  name: '',
  description: '',
  url: 'https://',
  avatar_url: '',
  contact: '',
  sort_order: 10,
  enabled: 1
};

export function FriendsPanel({ config, onSaveConfig, onNotify }: Props) {
  const [friends, setFriends] = useState<FriendRow[]>([]);
  const [draft, setDraft] = useState(EMPTY_FRIEND);
  const [editId, setEditId] = useState<number | null>(null);

  async function load() {
    setFriends(await api<FriendRow[]>('/admin/api/friends'));
  }

  useEffect(() => { load().catch((e) => onNotify(e.message, true)); }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (editId !== null) {
        await api(`/admin/api/friends/${editId}`, { method: 'PUT', body: JSON.stringify(draft) });
        onNotify('友链已更新');
      } else {
        await api('/admin/api/friends', { method: 'POST', body: JSON.stringify(draft) });
        onNotify('友链已添加');
      }
      setEditId(null);
      setDraft(EMPTY_FRIEND);
      await load();
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  async function remove(id: number) {
    await api(`/admin/api/friends/${id}`, { method: 'DELETE' });
    onNotify('已删除友链');
    await load();
  }

  return (
    <div className="panel">
      <div className="panel-head">
        <h3>友情链接管理</h3>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '0.85rem' }}>
          <input
            type="checkbox"
            className="toggle"
            checked={config.show_friends === '1'}
            onChange={(e) => onSaveConfig({ show_friends: e.target.checked })}
          />
          前台显示友链入口
        </label>
      </div>
      <p className="panel-note">
        为符合非交互式个人备案要求，友链仅由站长在后台手动录入审核，不向前台游客开放自由提交表单。
      </p>
      <form onSubmit={submit} style={{ marginBottom: 20 }}>
        <div className="form-grid">
          <div className="field">
            <label>友人站点名称</label>
            <input className="input" required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </div>
          <div className="field">
            <label>网站地址</label>
            <input className="input" required value={draft.url} onChange={(e) => setDraft({ ...draft, url: e.target.value })} />
          </div>
          <div className="field">
            <label>简短介绍</label>
            <input className="input" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
          </div>
          <div className="field">
            <label>联系方式备注（仅后台可见）</label>
            <input className="input" value={draft.contact} onChange={(e) => setDraft({ ...draft, contact: e.target.value })} />
          </div>
          <div className="field full">
            <ImageField label="友人头像" value={draft.avatar_url} onChange={(url) => setDraft({ ...draft, avatar_url: url })} onError={(m) => onNotify(m, true)} />
          </div>
        </div>
        <div className="actions-row">
          <button type="submit" className="btn btn-primary">
            <Plus size={15} /> {editId !== null ? '更新友链' : '新增友链'}
          </button>
          {editId !== null && (
            <button type="button" className="btn" onClick={() => { setEditId(null); setDraft(EMPTY_FRIEND); }}>取消</button>
          )}
        </div>
      </form>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>名称</th>
              <th>链接</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {friends.length === 0 ? (
              <tr><td colSpan={4} className="status-muted">暂未添加友链</td></tr>
            ) : (
              friends.map((f) => (
                <tr key={f.id}>
                  <td>{f.name}</td>
                  <td><a href={f.url} target="_blank" rel="noreferrer">{f.url}</a></td>
                  <td className={f.enabled ? 'status-ok' : 'status-muted'}>{f.enabled ? '显示' : '隐藏'}</td>
                  <td style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setEditId(f.id);
                        setDraft({
                          name: f.name,
                          description: f.description,
                          url: f.url,
                          avatar_url: f.avatar_url,
                          contact: f.contact,
                          sort_order: f.sort_order,
                          enabled: f.enabled
                        });
                      }}
                    >
                      编辑
                    </button>
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => remove(f.id)}>
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function SponsorPanel({ config, onSaveConfig, onNotify }: Props) {
  const [title, setTitle] = useState(config.sponsor_title || '');
  const [desc, setDesc] = useState(config.sponsor_desc || '');
  const [qrUrl, setQrUrl] = useState(config.sponsor_qr_url || '');
  const [sponsors, setSponsors] = useState<SponsorRow[]>([]);
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => {
    setTitle(config.sponsor_title || '');
    setDesc(config.sponsor_desc || '');
    setQrUrl(config.sponsor_qr_url || '');
  }, [config]);

  async function load() {
    setSponsors(await api<SponsorRow[]>('/admin/api/sponsors'));
  }

  useEffect(() => { load().catch((e) => onNotify(e.message, true)); }, []);

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    await onSaveConfig({ sponsor_title: title, sponsor_desc: desc, sponsor_qr_url: qrUrl });
  }

  async function addSponsor(e: React.FormEvent) {
    e.preventDefault();
    await api('/admin/api/sponsors', { method: 'POST', body: JSON.stringify({ name, amount, message }) });
    setName('');
    setAmount('');
    setMessage('');
    onNotify('已加入致谢名单');
    await load();
  }

  async function removeSponsor(id: number) {
    await api(`/admin/api/sponsors/${id}`, { method: 'DELETE' });
    onNotify('已移除致谢记录');
    await load();
  }

  return (
    <>
      <form className="panel" onSubmit={saveSettings}>
        <div className="panel-head">
          <h3>赞赏模块配置（默认关闭）</h3>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '0.85rem' }}>
            <input
              type="checkbox"
              className="toggle"
              checked={config.show_sponsor === '1'}
              onChange={(e) => onSaveConfig({ show_sponsor: e.target.checked })}
            />
            前台启用赞赏弹窗
          </label>
        </div>
        <p className="panel-note">
          个人备案站点禁止接入商业经营支付网关；本模块仅支持展示纯静态赞赏二维码与手动维护致谢名单，默认关闭。
        </p>
        <div className="form-grid">
          <div className="field">
            <label>模块标题</label>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <ImageField label="赞赏二维码图片" value={qrUrl} onChange={setQrUrl} onError={(m) => onNotify(m, true)} />
          <div className="field full">
            <label>寄语文案</label>
            <input className="input" value={desc} onChange={(e) => setDesc(e.target.value)} />
          </div>
        </div>
        <div className="actions-row">
          <button type="submit" className="btn btn-primary"><Save size={15} /> 保存赞赏设置</button>
        </div>
      </form>

      <div className="panel">
        <div className="panel-head">
          <h3>致谢名单</h3>
        </div>
        <form onSubmit={addSponsor} style={{ marginBottom: 18 }}>
          <div className="form-grid cols-3">
            <div className="field">
              <label>昵称</label>
              <input className="input" required value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="field">
              <label>心意备注</label>
              <input className="input" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="如：一杯美式" />
            </div>
            <div className="field">
              <label>留言</label>
              <input className="input" value={message} onChange={(e) => setMessage(e.target.value)} />
            </div>
          </div>
          <div className="actions-row">
            <button type="submit" className="btn btn-primary"><Plus size={15} /> 添加致谢</button>
          </div>
        </form>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>昵称</th><th>备注</th><th>留言</th><th>操作</th></tr>
            </thead>
            <tbody>
              {sponsors.length === 0 ? (
                <tr><td colSpan={4} className="status-muted">暂无致谢记录</td></tr>
              ) : (
                sponsors.map((s) => (
                  <tr key={s.id}>
                    <td>{s.name}</td>
                    <td>{s.amount}</td>
                    <td>{s.message}</td>
                    <td>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => removeSponsor(s.id)}>
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
