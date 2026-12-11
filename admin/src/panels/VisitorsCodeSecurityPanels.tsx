import React, { useEffect, useState } from 'react';
import { Ban, Save, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import type { VisitorsPayload } from '../types';

interface NotifyProps {
  onNotify: (msg: string, isErr?: boolean) => void;
}

interface ConfigSaveProps extends NotifyProps {
  config: Record<string, string>;
  onSaveConfig: (patch: Record<string, unknown>) => Promise<void>;
}

export function VisitorsPanel({ config, onSaveConfig, onNotify }: ConfigSaveProps) {
  const [data, setData] = useState<VisitorsPayload | null>(null);
  const [windowSec, setWindowSec] = useState(Number(config.rate_window_sec || 60));
  const [maxVisits, setMaxVisits] = useState(Number(config.rate_max_visits || 120));
  const [banSec, setBanSec] = useState(Number(config.rate_ban_sec || 180));
  const [banIp, setBanIp] = useState('');
  const [banReason, setBanReason] = useState('异常高频访问');
  const [banDuration, setBanDuration] = useState(0);

  async function load() {
    const res = await api<VisitorsPayload>('/admin/api/visitors');
    setData(res);
    setWindowSec(res.rateLimit.windowSec);
    setMaxVisits(res.rateLimit.maxVisits);
    setBanSec(res.rateLimit.banSec);
  }

  useEffect(() => { load().catch((e) => onNotify(e.message, true)); }, []);

  async function saveRate(e: React.FormEvent) {
    e.preventDefault();
    await onSaveConfig({
      rate_window_sec: windowSec,
      rate_max_visits: maxVisits,
      rate_ban_sec: banSec
    });
  }

  async function submitBan(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/admin/api/visitors/ban', {
        method: 'POST',
        body: JSON.stringify({ ip: banIp, reason: banReason, durationSec: banDuration })
      });
      setBanIp('');
      onNotify('已加入封禁名单');
      await load();
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  async function quickBan(ip: string) {
    await api('/admin/api/visitors/ban', {
      method: 'POST',
      body: JSON.stringify({ ip, reason: '后台手动拉黑', durationSec: 0 })
    });
    onNotify(`已封禁 ${ip}`);
    await load();
  }

  async function unban(ip: string) {
    await api(`/admin/api/visitors/ban/${encodeURIComponent(ip)}`, { method: 'DELETE' });
    onNotify(`已解除封禁 ${ip}`);
    await load();
  }

  async function clearLogs() {
    await api('/admin/api/visitors/logs', { method: 'DELETE' });
    onNotify('已清空访客明细记录');
    await load();
  }

  return (
    <>
      <form className="panel" onSubmit={saveRate}>
        <div className="panel-head">
          <h3>访问频率风控策略</h3>
        </div>
        <div className="form-grid cols-3">
          <div className="field">
            <label>统计时间窗口（秒）</label>
            <input className="input" type="number" min={10} max={3600} value={windowSec} onChange={(e) => setWindowSec(Number(e.target.value))} />
          </div>
          <div className="field">
            <label>窗口内允许最大访问次数</label>
            <input className="input" type="number" min={10} max={5000} value={maxVisits} onChange={(e) => setMaxVisits(Number(e.target.value))} />
          </div>
          <div className="field">
            <label>触发后自动封禁时长（秒）</label>
            <input className="input" type="number" min={30} max={86400} value={banSec} onChange={(e) => setBanSec(Number(e.target.value))} />
          </div>
        </div>
        <div className="actions-row">
          <button type="submit" className="btn btn-primary"><Save size={15} /> 保存限流参数</button>
        </div>
      </form>

      <div className="panel">
        <div className="panel-head">
          <h3>IP 封禁名单</h3>
        </div>
        <form onSubmit={submitBan} style={{ marginBottom: 16 }}>
          <div className="form-grid cols-3">
            <div className="field">
              <label>目标 IP</label>
              <input className="input" required value={banIp} onChange={(e) => setBanIp(e.target.value)} placeholder="如：1.2.3.4" />
            </div>
            <div className="field">
              <label>封禁原因</label>
              <input className="input" value={banReason} onChange={(e) => setBanReason(e.target.value)} />
            </div>
            <div className="field">
              <label>封禁时长（秒，0 为永久）</label>
              <input className="input" type="number" min={0} value={banDuration} onChange={(e) => setBanDuration(Number(e.target.value))} />
            </div>
          </div>
          <div className="actions-row">
            <button type="submit" className="btn btn-danger"><Ban size={14} /> 加入黑名单</button>
          </div>
        </form>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>IP</th><th>原因</th><th>到期时间</th><th>操作</th></tr>
            </thead>
            <tbody>
              {!data || data.banned.length === 0 ? (
                <tr><td colSpan={4} className="status-muted">当前无封禁 IP</td></tr>
              ) : (
                data.banned.map((b) => (
                  <tr key={b.ip}>
                    <td>{b.ip}</td>
                    <td>{b.reason}</td>
                    <td>{b.expires_at === 0 ? '永久' : new Date(b.expires_at).toLocaleString('zh-CN')}</td>
                    <td>
                      <button type="button" className="btn btn-sm" onClick={() => unban(b.ip)}>解除</button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h3>访客明细（最近 200 条）</h3>
          <button type="button" className="btn btn-sm btn-danger" onClick={clearLogs}>
            <Trash2 size={14} /> 清空明细
          </button>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>访问 IP</th><th>次数</th><th>系统</th><th>最近路径</th><th>最近访问时间</th><th>操作</th></tr>
            </thead>
            <tbody>
              {!data || data.visitors.length === 0 ? (
                <tr><td colSpan={6} className="status-muted">暂无访问明细</td></tr>
              ) : (
                data.visitors.map((v) => (
                  <tr key={v.ip}>
                    <td>{v.ip}</td>
                    <td>{v.visit_count}</td>
                    <td>{v.last_os}</td>
                    <td>{v.last_path}</td>
                    <td>{new Date(v.last_seen).toLocaleString('zh-CN')}</td>
                    <td>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => quickBan(v.ip)}>封禁</button>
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

export function CustomCodePanel({ config, onSaveConfig }: ConfigSaveProps) {
  const [enabled, setEnabled] = useState(config.enable_custom_code === '1');
  const [headHtml, setHeadHtml] = useState(config.custom_head_html || '');
  const [css, setCss] = useState(config.custom_css || '');
  const [footerHtml, setFooterHtml] = useState(config.custom_footer_html || '');
  const [footerJs, setFooterJs] = useState(config.custom_footer_js || '');

  useEffect(() => {
    setEnabled(config.enable_custom_code === '1');
    setHeadHtml(config.custom_head_html || '');
    setCss(config.custom_css || '');
    setFooterHtml(config.custom_footer_html || '');
    setFooterJs(config.custom_footer_js || '');
  }, [config]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    await onSaveConfig({
      enable_custom_code: enabled,
      custom_head_html: headHtml,
      custom_css: css,
      custom_footer_html: footerHtml,
      custom_footer_js: footerJs
    });
  }

  return (
    <form className="panel" onSubmit={save}>
      <div className="panel-head">
        <h3>自定义代码注入（Head / CSS / Footer / JS）</h3>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '0.85rem' }}>
          <input type="checkbox" className="toggle" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          启用前台注入
        </label>
      </div>
      <p className="panel-note">
        完整兼容你原先在旧主页挂载音乐播放器、统计脚本或自定义样式的习惯。备案审核期建议关闭开关，过审后一键启用即可。
      </p>
      {enabled && (
        <div className="warn-banner" role="alert">
          安全警告：当前已启用自定义代码注入，首页的 Content-Security-Policy (CSP) 策略将自动放宽以允许自定义脚本与外部资源执行。请确保下方代码来源完全可信；备案审核期间建议关闭。
        </div>
      )}
      <div className="form-grid">
        <div className="field full">
          <label>头部 HTML（注入 &lt;/head&gt; 前）</label>
          <textarea className="textarea code" value={headHtml} onChange={(e) => setHeadHtml(e.target.value)} placeholder="<!-- 可选统计或 meta 标签 -->" />
        </div>
        <div className="field full">
          <label>自定义 CSS</label>
          <textarea className="textarea code" value={css} onChange={(e) => setCss(e.target.value)} placeholder="/* 自定义样式覆盖 */" />
        </div>
        <div className="field full">
          <label>底部 HTML（可放音乐播放器组件等）</label>
          <textarea className="textarea code" value={footerHtml} onChange={(e) => setFooterHtml(e.target.value)} placeholder="<!-- 如黑曜音乐播放器 HTML -->" />
        </div>
        <div className="field full">
          <label>底部 JS 脚本</label>
          <textarea className="textarea code" value={footerJs} onChange={(e) => setFooterJs(e.target.value)} placeholder="// 自定义前端脚本" />
        </div>
      </div>
      <div className="actions-row">
        <button type="submit" className="btn btn-primary"><Save size={15} /> 保存自定义代码</button>
      </div>
    </form>
  );
}

export function SecurityPanel({
  username,
  hasAdminKey,
  onUpdated,
  onNotify
}: {
  username: string;
  hasAdminKey: boolean;
  onUpdated: (nextUser: string, nextHasKey: boolean) => void;
  onNotify: (msg: string, isErr?: boolean) => void;
}) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newUsername, setNewUsername] = useState(username);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [newAdminKey, setNewAdminKey] = useState('');
  const [clearAdminKey, setClearAdminKey] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (newPassword && newPassword !== confirmPassword) {
      onNotify('两次输入的新密码不一致', true);
      return;
    }
    try {
      const res = await api<{ username: string; hasAdminKey: boolean }>('/admin/api/account/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword, newUsername, newPassword, newAdminKey, clearAdminKey })
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setNewAdminKey('');
      setClearAdminKey(false);
      onUpdated(res.username, res.hasAdminKey);
      onNotify('安全凭据已更新，其余设备会话已自动下线');
    } catch (err) {
      onNotify((err as Error).message, true);
    }
  }

  async function revokeOthers() {
    await api('/admin/api/account/revoke-others', { method: 'POST' });
    onNotify('已注销除当前浏览器外的全部登录会话');
  }

  return (
    <form className="panel" onSubmit={submit}>
      <div className="panel-head">
        <h3>管理员账号与双重登录口令</h3>
        <button type="button" className="btn btn-sm" onClick={revokeOthers}>
          <ShieldCheck size={14} /> 下线其余设备
        </button>
      </div>
      <p className="panel-note">
        密码采用 scrypt 强哈希加盐存储，所有写接口强制校验 CSRF 令牌与 HttpOnly Strict 会话 Cookie。当前登录口令密钥状态：
        <strong>{hasAdminKey ? ' 已启用' : ' 未启用'}</strong>。
      </p>
      <div className="form-grid">
        <div className="field">
          <label>管理员用户名</label>
          <input className="input" required value={newUsername} onChange={(e) => setNewUsername(e.target.value)} />
        </div>
        <div className="field">
          <label>当前密码（修改前必填验证）</label>
          <input className="input" type="password" required value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} />
        </div>
        <div className="field">
          <label>新密码（留空则不修改，至少 8 位）</label>
          <input className="input" type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
        </div>
        <div className="field">
          <label>确认新密码</label>
          <input className="input" type="password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} />
        </div>
        <div className="field">
          <label>设置 / 更换独立登录口令密钥（可选，类似小枫登陆秘钥）</label>
          <input className="input" type="password" value={newAdminKey} onChange={(e) => setNewAdminKey(e.target.value)} placeholder="留空则保持不变" />
        </div>
        <div className="field" style={{ justifyContent: 'flex-end' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" className="toggle" checked={clearAdminKey} onChange={(e) => setClearAdminKey(e.target.checked)} />
            清除登录口令密钥（仅用账号密码登录）
          </label>
        </div>
      </div>
      <div className="actions-row">
        <button type="submit" className="btn btn-primary"><Save size={15} /> 更新安全设置</button>
      </div>
    </form>
  );
}
