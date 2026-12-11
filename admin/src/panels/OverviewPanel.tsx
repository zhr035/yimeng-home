import React from 'react';
import { RefreshCw, ExternalLink } from 'lucide-react';
import type { OverviewData } from '../types';

interface Props {
  data: OverviewData | null;
  onRefresh: () => void;
  onClearCache: () => void;
}

export function OverviewPanel({ data, onRefresh, onClearCache }: Props) {
  if (!data) {
    return <div className="panel">正在加载站点概览...</div>;
  }

  const maxPv = Math.max(1, ...data.trend.map((d) => d.pv));

  return (
    <>
      <div className="compliance-banner">
        备案合规状态：ICP 备案号 <strong>{data.icpNumber || '未填写'}</strong>，公安备案号{' '}
        <strong>{data.policeNumber || '待办理后填写（当前自动隐藏）'}</strong>，自定义外链代码{' '}
        <strong>{data.customCodeEnabled ? '已开启' : '已关闭（推荐审核期保持关闭）'}</strong>。
      </div>

      <div className="stats-grid">
        <div className="stat-box">
          <div className="stat-label">累计浏览量 (PV)</div>
          <div className="stat-value">{data.totalPv.toLocaleString()}</div>
          <div className="stat-sub">今日 +{data.todayPv}</div>
        </div>
        <div className="stat-box">
          <div className="stat-label">独立访客 (UV)</div>
          <div className="stat-value">{data.totalUv.toLocaleString()}</div>
          <div className="stat-sub">今日 +{data.todayUv} · 累计 IP {data.uniqueIps}</div>
        </div>
        <div className="stat-box">
          <div className="stat-label">站点运行天数</div>
          <div className="stat-value">{data.runningDays} 天</div>
          <div className="stat-sub">
            状态：<span className={data.siteEnabled ? 'status-ok' : 'status-warn'}>
              {data.siteEnabled ? '正常开放' : '维护模式'}
            </span>
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-label">公开内容与风控</div>
          <div className="stat-value">{data.counts.sites} 空间</div>
          <div className="stat-sub">
            一言 {data.counts.quotes} 条 · 已封禁 IP {data.bannedCount}
          </div>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <h3>近 14 日访问趋势</h3>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={onClearCache}>
              <RefreshCw size={14} /> 刷新缓存
            </button>
            <button type="button" className="btn btn-sm" onClick={onRefresh}>
              重新加载
            </button>
            <a className="btn btn-sm btn-primary" href="/" target="_blank" rel="noreferrer">
              <ExternalLink size={14} /> 查看主页
            </a>
          </div>
        </div>
        {data.trend.length === 0 ? (
          <p className="panel-note">暂无访问记录，打开前台主页后会自动汇总统计。</p>
        ) : (
          <div className="trend-bars">
            {data.trend.map((item) => (
              <div className="trend-col" key={item.day} title={`${item.day}: PV ${item.pv} / UV ${item.uv}`}>
                <div className="trend-bar-wrap">
                  <div
                    className="trend-bar"
                    style={{ height: `${Math.max(5, Math.round((item.pv / maxPv) * 100))}%` }}
                  />
                </div>
                <span className="trend-day">{item.day.slice(5)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="panel">
        <div className="panel-head">
          <h3>最近访客记录</h3>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>访问 IP</th>
                <th>次数</th>
                <th>设备系统</th>
                <th>路径</th>
                <th>最近访问时间</th>
              </tr>
            </thead>
            <tbody>
              {data.recentVisitors.length === 0 ? (
                <tr>
                  <td colSpan={5} className="status-muted">暂无访问记录</td>
                </tr>
              ) : (
                data.recentVisitors.map((v) => (
                  <tr key={v.ip}>
                    <td>{v.ip}</td>
                    <td>{v.visit_count}</td>
                    <td>{v.last_os}</td>
                    <td>{v.last_path}</td>
                    <td>{new Date(v.last_seen).toLocaleString('zh-CN')}</td>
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
