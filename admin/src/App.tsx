import React, { useEffect, useState } from 'react';
import {
  Activity,
  Code2,
  Compass,
  Heart,
  Layers,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Settings,
  Sliders,
  Sparkles,
  User,
  Users
} from 'lucide-react';
import { api, setCsrfToken } from './lib/api';
import type { OverviewData } from './types';
import { OverviewPanel } from './panels/OverviewPanel';
import { ProfilePanel, SiteConfigPanel } from './panels/ConfigProfilePanels';
import { ModulesContactsPanel } from './panels/ModulesContactsPanel';
import { SitesPanel } from './panels/SitesPanel';
import { QuotesLifestylePanel } from './panels/QuotesLifestylePanel';
import { FriendsPanel, SponsorPanel } from './panels/FriendsSponsorPanel';
import { ScenesPanel } from './panels/ScenesPanel';
import { CustomCodePanel, SecurityPanel, VisitorsPanel } from './panels/VisitorsCodeSecurityPanels';

type TabKey =
  | 'overview'
  | 'config'
  | 'profile'
  | 'modules'
  | 'sites'
  | 'quotes'
  | 'scenes'
  | 'friends'
  | 'sponsor'
  | 'visitors'
  | 'code'
  | 'security';

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: React.ComponentType<{ size?: number }> }> = [
  { key: 'overview', label: '后台总览', icon: LayoutDashboard },
  { key: 'config', label: '基础与备案', icon: Settings },
  { key: 'profile', label: '个人资料', icon: User },
  { key: 'modules', label: '首页模块与联系', icon: Sliders },
  { key: 'sites', label: '旗下空间', icon: Compass },
  { key: 'quotes', label: '一言与日常志趣', icon: Sparkles },
  { key: 'scenes', label: '3D 导演台', icon: Layers },
  { key: 'friends', label: '友情链接', icon: Users },
  { key: 'sponsor', label: '赞赏支持', icon: Heart },
  { key: 'visitors', label: '访问与风控', icon: Activity },
  { key: 'code', label: '自定义代码', icon: Code2 },
  { key: 'security', label: '账号安全', icon: Lock }
];

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authed, setAuthed] = useState(false);
  const [username, setUsername] = useState('');
  const [hasAdminKey, setHasAdminKey] = useState(false);
  const [requireKeyOnLogin, setRequireKeyOnLogin] = useState(false);

  const [loginUser, setLoginUser] = useState('admin');
  const [loginPass, setLoginPass] = useState('');
  const [loginKey, setLoginKey] = useState('');
  const [loginErr, setLoginErr] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  const [tab, setTab] = useState<TabKey>('overview');
  const [menuOpen, setMenuOpen] = useState(false);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [config, setConfig] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);

  function notify(msg: string, err = false) {
    setToast({ msg, err });
    window.setTimeout(() => {
      setToast((cur) => (cur?.msg === msg ? null : cur));
    }, 3200);
  }

  async function loadCore() {
    const [ov, cfg] = await Promise.all([
      api<OverviewData>('/admin/api/overview'),
      api<Record<string, string>>('/admin/api/config')
    ]);
    setOverview(ov);
    setConfig(cfg);
  }

  useEffect(() => {
    (async () => {
      try {
        const sess = await api<{
          authenticated: boolean;
          username: string;
          hasAdminKey: boolean;
          csrfToken: string;
        }>('/admin/api/session');
        if (sess.authenticated) {
          setCsrfToken(sess.csrfToken);
          setUsername(sess.username);
          setHasAdminKey(sess.hasAdminKey);
          setAuthed(true);
          await loadCore();
        }
      } catch {
        try {
          const meta = await api<{ requireAdminKey: boolean }>('/admin/api/auth-meta');
          setRequireKeyOnLogin(meta.requireAdminKey);
        } catch {
          // ignore
        }
      } finally {
        setAuthChecked(true);
      }
    })();
  }, []);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginErr('');
    setLoggingIn(true);
    try {
      const res = await api<{
        username: string;
        hasAdminKey: boolean;
        csrfToken: string;
      }>('/admin/api/login', {
        method: 'POST',
        body: JSON.stringify({ username: loginUser, password: loginPass, adminKey: loginKey })
      });
      setCsrfToken(res.csrfToken);
      setUsername(res.username);
      setHasAdminKey(res.hasAdminKey);
      setAuthed(true);
      setLoginPass('');
      setLoginKey('');
      await loadCore();
    } catch (err) {
      setLoginErr((err as Error).message || '登录失败');
    } finally {
      setLoggingIn(false);
    }
  }

  async function handleLogout() {
    try {
      await api('/admin/api/logout', { method: 'POST' });
    } finally {
      setCsrfToken('');
      setAuthed(false);
    }
  }

  async function saveConfig(patch: Record<string, unknown>) {
    try {
      const res = await api<{ config: Record<string, string> }>('/admin/api/config', {
        method: 'PUT',
        body: JSON.stringify(patch)
      });
      setConfig(res.config);
      notify('配置已保存并立即生效');
      api<OverviewData>('/admin/api/overview').then(setOverview).catch(() => {});
    } catch (err) {
      notify((err as Error).message, true);
    }
  }

  async function clearCache() {
    try {
      await api('/admin/api/cache/clear', { method: 'POST' });
      notify('前台页面与数据缓存已刷新');
    } catch (err) {
      notify((err as Error).message, true);
    }
  }

  if (!authChecked) {
    return <div className="login-shell">正在验证会话...</div>;
  }

  if (!authed) {
    return (
      <div className="login-shell">
        <form className="login-card" onSubmit={handleLogin}>
          <div className="login-brand">
            <img src="/assets/brand/yimeng-avatar.png" alt="忆梦" />
            <div>
              <h1>忆梦主页控制台</h1>
              <p>zhr035.com 内容与备案治理中心</p>
            </div>
          </div>
          <div className="field" style={{ marginBottom: 14 }}>
            <label>管理员账号</label>
            <input className="input" required autoFocus value={loginUser} onChange={(e) => setLoginUser(e.target.value)} />
          </div>
          <div className="field" style={{ marginBottom: 14 }}>
            <label>密码</label>
            <input className="input" type="password" required value={loginPass} onChange={(e) => setLoginPass(e.target.value)} />
          </div>
          {requireKeyOnLogin && (
            <div className="field" style={{ marginBottom: 14 }}>
              <label>登录口令密钥</label>
              <input className="input" type="password" required value={loginKey} onChange={(e) => setLoginKey(e.target.value)} />
            </div>
          )}
          {loginErr && (
            <p style={{ color: '#f3a1a1', fontSize: '0.85rem', margin: '0 0 14px' }}>{loginErr}</p>
          )}
          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={loggingIn}>
            {loggingIn ? '登录中...' : '进入控制台'}
          </button>
        </form>
      </div>
    );
  }

  const currentNav = NAV_ITEMS.find((n) => n.key === tab) || NAV_ITEMS[0];

  return (
    <div className="admin-shell">
      <aside className={`admin-sidebar${menuOpen ? ' open' : ''}`}>
        <div className="brand-row">
          <img src="/assets/brand/yimeng-avatar.png" alt="忆梦" />
          <div>
            <div className="brand-title">忆梦控制台</div>
            <div className="brand-sub">zhr035.com</div>
          </div>
        </div>
        <nav className="nav-group" aria-label="后台导航">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                className={`nav-btn${tab === item.key ? ' active' : ''}`}
                onClick={() => {
                  setTab(item.key);
                  setMenuOpen(false);
                }}
              >
                <Icon size={16} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
        <div className="sidebar-footer">
          <div className="status-muted" style={{ fontSize: 12, padding: '0 8px' }}>
            当前登录：{username}
          </div>
          <button type="button" className="btn btn-sm" onClick={handleLogout}>
            <LogOut size={14} /> 退出登录
          </button>
        </div>
      </aside>

      <div className="admin-main">
        <header className="admin-topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <button type="button" className="btn btn-sm mobile-menu-btn" onClick={() => setMenuOpen((o) => !o)} aria-label="展开菜单">
              <Menu size={16} />
            </button>
            <h2>{currentNav.label}</h2>
          </div>
          <div className="topbar-actions">
            <a className="btn btn-sm" href="/" target="_blank" rel="noreferrer">
              预览前台
            </a>
          </div>
        </header>

        <main className="admin-body">
          {tab === 'overview' && (
            <OverviewPanel data={overview} onRefresh={() => loadCore()} onClearCache={clearCache} />
          )}
          {tab === 'config' && (
            <SiteConfigPanel config={config} onSave={saveConfig} onError={(m) => notify(m, true)} />
          )}
          {tab === 'profile' && (
            <ProfilePanel config={config} onSave={saveConfig} onError={(m) => notify(m, true)} />
          )}
          {tab === 'modules' && (
            <ModulesContactsPanel config={config} onSaveConfig={saveConfig} onNotify={notify} />
          )}
          {tab === 'sites' && (
            <SitesPanel config={config} onSaveConfig={saveConfig} onNotify={notify} />
          )}
          {tab === 'quotes' && <QuotesLifestylePanel onNotify={notify} />}
          {tab === 'scenes' && <ScenesPanel onNotify={notify} />}
          {tab === 'friends' && (
            <FriendsPanel config={config} onSaveConfig={saveConfig} onNotify={notify} />
          )}
          {tab === 'sponsor' && (
            <SponsorPanel config={config} onSaveConfig={saveConfig} onNotify={notify} />
          )}
          {tab === 'visitors' && (
            <VisitorsPanel config={config} onSaveConfig={saveConfig} onNotify={notify} />
          )}
          {tab === 'code' && (
            <CustomCodePanel config={config} onSaveConfig={saveConfig} onNotify={notify} />
          )}
          {tab === 'security' && (
            <SecurityPanel
              username={username}
              hasAdminKey={hasAdminKey}
              onUpdated={(u, hk) => {
                setUsername(u);
                setHasAdminKey(hk);
              }}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {toast && <div className={`toast${toast.err ? ' error' : ''}`}>{toast.msg}</div>}
    </div>
  );
}
