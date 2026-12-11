import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import type { LifestyleRow, QuoteRow } from '../types';

interface Props {
  onNotify: (msg: string, isErr?: boolean) => void;
}

export function QuotesLifestylePanel({ onNotify }: Props) {
  const [quotes, setQuotes] = useState<QuoteRow[]>([]);
  const [qContent, setQContent] = useState('');
  const [qAuthor, setQAuthor] = useState('');

  const [items, setItems] = useState<LifestyleRow[]>([]);
  const [lKind, setLKind] = useState<'routine' | 'interest'>('routine');
  const [lLabel, setLLabel] = useState('');
  const [lDetail, setLDetail] = useState('');
  const [lPct, setLPct] = useState(90);
  const [lSort, setLSort] = useState(10);

  async function loadAll() {
    try {
      const [q, l] = await Promise.all([
        api<QuoteRow[]>('/admin/api/quotes'),
        api<LifestyleRow[]>('/admin/api/lifestyle')
      ]);
      setQuotes(q);
      setItems(l);
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  useEffect(() => { loadAll(); }, []);

  async function addQuote(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/admin/api/quotes', {
        method: 'POST',
        body: JSON.stringify({ content: qContent, author: qAuthor, enabled: 1 })
      });
      setQContent('');
      setQAuthor('');
      onNotify('一言已加入本地语录库');
      await loadAll();
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  async function deleteQuote(id: number) {
    await api(`/admin/api/quotes/${id}`, { method: 'DELETE' });
    onNotify('已删除语录');
    await loadAll();
  }

  async function addLifestyle(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/admin/api/lifestyle', {
        method: 'POST',
        body: JSON.stringify({ kind: lKind, label: lLabel, detail: lDetail, pct: lPct, sort_order: lSort, enabled: 1 })
      });
      setLLabel('');
      setLDetail('');
      onNotify('已新增条项');
      await loadAll();
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  async function deleteLifestyle(id: number) {
    await api(`/admin/api/lifestyle/${id}`, { method: 'DELETE' });
    onNotify('已删除条项');
    await loadAll();
  }

  return (
    <>
      <div className="panel">
        <div className="panel-head">
          <h3>纯本地每日一言 / 诗句库</h3>
        </div>
        <p className="panel-note">
          替代不稳定且阻塞首屏的第三方一言接口：前台按日轮换并支持点击「换一句」，毫秒级本地响应。
        </p>
        <form onSubmit={addQuote} style={{ marginBottom: 18 }}>
          <div className="form-grid cols-3">
            <div className="field" style={{ gridColumn: 'span 2' }}>
              <label>诗句 / 语录正文</label>
              <input className="input" required value={qContent} onChange={(e) => setQContent(e.target.value)} placeholder="如：醉后不知天在水，满船清梦压星河。" />
            </div>
            <div className="field">
              <label>作者 / 出处</label>
              <input className="input" value={qAuthor} onChange={(e) => setQAuthor(e.target.value)} placeholder="如：唐温如" />
            </div>
          </div>
          <div className="actions-row">
            <button type="submit" className="btn btn-primary"><Plus size={15} /> 添加语录</button>
          </div>
        </form>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>正文</th>
                <th>出处</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {quotes.map((q) => (
                <tr key={q.id}>
                  <td>{q.content}</td>
                  <td>{q.author || '佚名'}</td>
                  <td>
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => deleteQuote(q.id)}>
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h3>日常节律与个人志趣（第四幕展示）</h3>
        </div>
        <form onSubmit={addLifestyle} style={{ marginBottom: 18 }}>
          <div className="form-grid cols-3">
            <div className="field">
              <label>分类</label>
              <select className="select" value={lKind} onChange={(e) => setLKind(e.target.value as 'routine' | 'interest')}>
                <option value="routine">日常节律（如 07:00 晨起）</option>
                <option value="interest">兴趣与技能（如 全栈工程 92%）</option>
              </select>
            </div>
            <div className="field">
              <label>标题</label>
              <input className="input" required value={lLabel} onChange={(e) => setLLabel(e.target.value)} placeholder="如：07:00 晨起 或 视觉与动效" />
            </div>
            <div className="field">
              <label>排序</label>
              <input className="input" type="number" value={lSort} onChange={(e) => setLSort(Number(e.target.value))} />
            </div>
            <div className="field" style={{ gridColumn: 'span 2' }}>
              <label>简短说明</label>
              <input className="input" value={lDetail} onChange={(e) => setLDetail(e.target.value)} placeholder="简短描述" />
            </div>
            <div className="field">
              <label>专注度百分比（志趣项显示）</label>
              <input className="input" type="number" min={0} max={100} value={lPct} onChange={(e) => setLPct(Number(e.target.value))} />
            </div>
          </div>
          <div className="actions-row">
            <button type="submit" className="btn btn-primary"><Plus size={15} /> 新增条项</button>
          </div>
        </form>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>类型</th>
                <th>标题</th>
                <th>说明</th>
                <th>数值</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it) => (
                <tr key={it.id}>
                  <td>{it.kind === 'routine' ? '日常节律' : '个人志趣'}</td>
                  <td>{it.label}</td>
                  <td>{it.detail}</td>
                  <td>{it.kind === 'interest' ? `${it.pct}%` : '-'}</td>
                  <td>
                    <button type="button" className="btn btn-sm btn-danger" onClick={() => deleteLifestyle(it.id)}>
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
