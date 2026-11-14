import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import './styles.css';
import { UIProvider } from './ui';
import { Icon } from './icons';
import { CATALOG, ResIcon, recordVisit } from './catalog';
import * as V from './pages/vpc';
import * as S from './pages/security';
import * as I from './pages/instances';
import * as E from './pages/ec2misc';
import * as L from './pages/elb';
import * as F from './pages/firewall';
import { Launch } from './pages/launch';
import { Connect } from './pages/connect';
import { VpcDashboard, Ec2Dashboard, Home } from './pages/dashboards';
import { CreateVpcWizard } from './pages/vpcwizard';
import { CreateLoadBalancer } from './pages/createlb';
import * as R from './pages/rds';
import * as D from './pages/docdb';

type NavDef = { title: string; groups: [string, [string, string][]][] };
type Svc = 'vpc' | 'ec2' | 'rds' | 'docdb';
export const NAV: Record<Svc, NavDef> = {
  vpc: {
    title: 'VPC',
    groups: [
      ['Virtual private cloud', [
        ['Your VPCs', '/vpc/vpcs'], ['Subnets', '/vpc/subnets'], ['Route tables', '/vpc/route-tables'],
        ['Internet gateways', '/vpc/igws'], ['Egress-only internet gateways', '/vpc/eigws'], ['DHCP option sets', '/vpc/dhcp'],
        ['Elastic IPs', '/vpc/eips'], ['Managed prefix lists', '/vpc/prefix-lists'], ['Endpoints', '/vpc/endpoints'],
        ['NAT gateways', '/vpc/nat'], ['Peering connections', '/vpc/peering'],
      ]],
      ['Security', [['Network ACLs', '/vpc/nacls'], ['Security groups', '/vpc/security-groups']]],
      ['Network Firewall', [['Firewalls', '/vpc/firewalls'], ['Firewall policies', '/vpc/firewall-policies'], ['Network Firewall rule groups', '/vpc/rule-groups']]],
    ],
  },
  ec2: {
    title: 'EC2',
    groups: [
      ['Instances', [['Instances', '/ec2/instances'], ['Instance Types', '/ec2/instance-types']]],
      ['Images', [['AMIs', '/ec2/amis']]],
      ['Elastic Block Store', [['Volumes', '/ec2/volumes'], ['Snapshots', '/ec2/snapshots']]],
      ['Network & Security', [['Security Groups', '/ec2/security-groups'], ['Elastic IPs', '/ec2/eips'], ['Key Pairs', '/ec2/key-pairs'], ['Network Interfaces', '/ec2/enis']]],
      ['Load Balancing', [['Load Balancers', '/ec2/load-balancers'], ['Target Groups', '/ec2/target-groups']]],
    ],
  },
  rds: {
    title: 'RDS',
    groups: [
      ['Databases', [['Databases', '/rds/databases'], ['Snapshots', '/rds/snapshots']]],
      ['Configuration', [['Subnet groups', '/rds/subnet-groups'], ['Parameter groups', '/rds/parameter-groups']]],
    ],
  },
  docdb: {
    title: 'DocumentDB',
    groups: [
      ['Clusters', [['Clusters', '/docdb/clusters'], ['Instances', '/docdb/instances']]],
    ],
  },
};
const isSvc = (s: string): s is Svc => s in NAV;

const EXTRA_CRUMBS: Record<string, [string, string?][]> = {
  '/ec2/launch': [['Instances', '/ec2/instances'], ['Launch an instance']],
  '/ec2/create-lb': [['Load balancers', '/ec2/load-balancers'], ['Create load balancer']],
  '/vpc/create-vpc': [['Your VPCs', '/vpc/vpcs'], ['Create VPC']],
  '/rds/create': [['Databases', '/rds/databases'], ['Create database']],
  '/docdb/create': [['Clusters', '/docdb/clusters'], ['Create cluster']],
};

const QUICK_ACTIONS: [string, string][] = [['Launch instance', '/ec2/launch'], ['Create VPC', '/vpc/create-vpc'], ['Create load balancer', '/ec2/create-lb'], ['Create database', '/rds/create'], ['Create DocumentDB cluster', '/docdb/create']];

const store = {
  get: (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch {} },
};

/* ---------------- Theme ---------------- */

type Theme = 'system' | 'light' | 'dark';
function applyTheme(t: Theme) {
  if (t === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

function ThemeMenu() {
  const [t, setT] = useState<Theme>(() => store.get('cloudlab-theme', 'system') as Theme);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { applyTheme(t); store.set('cloudlab-theme', t); }, [t]);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const icon = t === 'light' ? 'sun' : t === 'dark' ? 'moon' : 'monitor';
  return (
    <div className="dropdown" ref={ref}>
      <button className="icon-btn" title="Theme" aria-label="Theme" onClick={() => setOpen(!open)}><Icon name={icon} size={18} /></button>
      {open && (
        <div className="menu" style={{ minWidth: 180 }}>
          {(['light', 'dark', 'system'] as Theme[]).map((x) => (
            <button key={x} className={t === x ? 'checked' : ''} onClick={() => { setT(x); setOpen(false); (document.activeElement as HTMLElement)?.blur(); }}>
              <Icon name={x === 'light' ? 'sun' : x === 'dark' ? 'moon' : 'monitor'} /> {x[0].toUpperCase() + x.slice(1)}{x === 'system' ? ' default' : ''}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- Search ---------------- */

function Search() {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hl, setHl] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const all = useMemo(() => {
    const pages: { label: string; to: string; group: string }[] = [];
    for (const [svc, d] of Object.entries(NAV)) {
      pages.push({ label: `${d.title} dashboard`, to: `/${svc}`, group: 'Services' });
      for (const [, links] of d.groups) for (const [l, to] of links) pages.push({ label: l, to, group: d.title });
    }
    for (const [l, to] of QUICK_ACTIONS) pages.push({ label: l, to, group: 'Actions' });
    return pages;
  }, []);
  const res = q.trim() ? all.filter((p) => `${p.label} ${p.group}`.toLowerCase().includes(q.toLowerCase().trim())).slice(0, 12) : all.filter((p) => !Object.values(NAV).some((d) => d.title === p.group));
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const typing = /INPUT|TEXTAREA|SELECT/.test((e.target as HTMLElement).tagName);
      if ((e.key === '/' && !typing) || (e.altKey && e.code === 'KeyS')) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const go = (to: string) => { nav(to); setQ(''); setOpen(false); input.current?.blur(); };
  let lastGroup = '';
  return (
    <div className="tb-search">
      <Icon name="search" />
      <input
        ref={input} value={q} placeholder="Search" aria-label="Search services and pages"
        onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => { setQ(e.target.value); setHl(0); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setHl((h) => Math.min(res.length - 1, h + 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setHl((h) => Math.max(0, h - 1)); }
          if (e.key === 'Enter' && res[hl]) go(res[hl].to);
          if (e.key === 'Escape') input.current?.blur();
        }}
      />
      <kbd>[Option+S]</kbd>
      {open && res.length > 0 && (
        <div className="tb-results">
          {res.map((r, i) => {
            const head = r.group !== lastGroup ? <div className="grp">{(lastGroup = r.group)}</div> : null;
            return (
              <React.Fragment key={r.to + r.label}>
                {head}
                <button className={i === hl ? 'hl' : ''} onMouseDown={() => go(r.to)} onMouseEnter={() => setHl(i)}>
                  {r.label}<small>{r.to}</small>
                </button>
              </React.Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ---------------- Sidebar ---------------- */

function SideNav({ svc, onClose }: { svc: Svc; onClose: () => void }) {
  const d = NAV[svc];
  const [closed, setClosed] = useState<string[]>(() => JSON.parse(store.get('cloudlab-nav-groups', '[]')));
  const toggle = (g: string) => {
    const next = closed.includes(g) ? closed.filter((x) => x !== g) : [...closed, g];
    setClosed(next);
    store.set('cloudlab-nav-groups', JSON.stringify(next));
  };
  return (
    <nav className="nav" aria-label={`${d.title} navigation`}>
      <div className="nav-head">
        <Link to={`/${svc}`}>{d.title}</Link>
        <button className="icon-btn" title="Close navigation" aria-label="Close navigation" onClick={onClose}><Icon name="angle-left" /></button>
      </div>
      <div className="nav-list">
        <NavLink to={`/${svc}`} end>Dashboard</NavLink>
        <div className="nav-divider" />
        {d.groups.map(([g, links]) => {
          const key = `${svc}:${g}`;
          const isClosed = closed.includes(key);
          return (
            <div key={g} className="nav-grp">
              <button className={`nav-grp-btn ${isClosed ? 'closed' : ''}`} onClick={() => toggle(key)} aria-expanded={!isClosed}>
                <Icon name="angle-down" /> {g}
              </button>
              {!isClosed && links.map(([l, to]) => <NavLink key={to} to={to}>{l}</NavLink>)}
            </div>
          );
        })}
        <div className="nav-divider" />
        {(Object.keys(NAV) as Svc[]).filter((x) => x !== svc).map((x) => <NavLink key={x} to={`/${x}`}>{NAV[x].title} console</NavLink>)}
      </div>
    </nav>
  );
}

function Crumbs({ path, svc }: { path: string; svc?: Svc }) {
  if (!svc) return <div className="crumbs"><span>Console Home</span></div>;
  const d = NAV[svc];
  const trail: [string, string?][] = [[d.title, `/${svc}`]];
  if (EXTRA_CRUMBS[path]) trail.push(...EXTRA_CRUMBS[path]);
  else if (path.startsWith('/ec2/connect/')) trail.push(['Instances', '/ec2/instances'], [path.split('/').pop()!], ['Connect to instance']);
  else if (path === `/${svc}`) trail.push(['Dashboard']);
  else {
    const hit = d.groups.flatMap(([, l]) => l).find(([, to]) => to === path);
    if (hit) trail.push([hit[0]]);
  }
  return (
    <div className="crumbs">
      {trail.map(([l, to], i) => (
        <React.Fragment key={i}>
          {i > 0 && <Icon name="angle-right" size={12} />}
          {to && i < trail.length - 1 ? <Link to={to}>{l}</Link> : <span>{l}</span>}
        </React.Fragment>
      ))}
    </div>
  );
}

/* ---------------- All services menu ---------------- */

function AllServicesMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  return (
    <div className="dropdown" ref={ref}>
      <button className={`icon-btn ${open ? 'on' : ''}`} title="All services" aria-label="All services" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="grid" size={18} /></button>
      {open && (
        <div className="svc-menu">
          {(['EC2', 'VPC', 'RDS', 'DocumentDB'] as const).map((svc) => (
            <div key={svc}>
              <div className="svc-menu-h">{svc}</div>
              {CATALOG.filter((c) => c.svc === svc).map((c) => (
                <Link key={c.to} to={c.to} className="svc-menu-item"><ResIcon glyph={c.glyph} family={c.family} size={24} /><span>{c.label}</span></Link>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- Local backend status ---------------- */

function LabStatus() {
  const [up, setUp] = useState<boolean | null>(null);
  useEffect(() => {
    const check = () =>
      fetch('/api/call', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ service: 'ec2', op: 'DescribeRegions', input: {} }) })
        .then((r) => setUp(r.ok))
        .catch(() => setUp(false));
    check();
    const t = setInterval(check, 15000);
    return () => clearInterval(t);
  }, []);
  const label = up === null ? 'Connecting…' : up ? 'Local lab' : 'Lab engine offline';
  return (
    <div className={`lab-status ${up === null ? 'pend' : up ? 'ok' : 'bad'}`} title={up === false ? 'Start the local engine: docker compose up -d' : 'Everything runs on this machine'}>
      <span className="dot" />
      <div><b>{label}</b><small>Running on localhost</small></div>
    </div>
  );
}

/* ---------------- Shell ---------------- */

function Shell() {
  const loc = useLocation();
  const seg = loc.pathname.split('/')[1];
  const svc = isSvc(seg) ? seg : undefined;
  const [navOpen, setNavOpen] = useState(() => store.get('cloudlab-nav-open', window.innerWidth > 860 ? '1' : '0') === '1');
  const setNav = (v: boolean) => { setNavOpen(v); store.set('cloudlab-nav-open', v ? '1' : '0'); };
  // Braces matter: newer Chrome returns a Promise from scrollTo, which React would treat as a cleanup.
  useEffect(() => {
    window.scrollTo(0, 0);
    recordVisit(loc.pathname);
  }, [loc.pathname]);

  return (
    <>
      <header className="topbar">
        <Link to="/" className="brand">
          <svg className="mark" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="15" /><circle cx="50" cy="15" r="10.5" /><circle cx="80.3" cy="32.5" r="10.5" /><circle cx="80.3" cy="67.5" r="10.5" /><circle cx="50" cy="85" r="10.5" /><circle cx="19.7" cy="67.5" r="10.5" /><circle cx="19.7" cy="32.5" r="10.5" /></svg>
          PocketCloud
        </Link>
        <div className="tb-sep" />
        <AllServicesMenu />
        <Search />
        <div className="tb-spacer" />
        <Link to="/ec2/instances" className="icon-btn" title="Instances / Connect" aria-label="Instances"><Icon name="terminal" size={18} /></Link>
        <ThemeMenu />
        <div className="tb-sep" />
        <LabStatus />
      </header>
      <div className="subbar">
        {svc && (
          <button className={`icon-btn bordered ${navOpen ? 'on' : ''}`} title={navOpen ? 'Hide navigation' : 'Show navigation'} aria-label="Toggle navigation" onClick={() => setNav(!navOpen)}>
            <Icon name="panel" size={18} />
          </button>
        )}
        <Crumbs path={loc.pathname} svc={svc} />
      </div>
      <div className={svc ? `shell ${navOpen ? '' : 'collapsed'}` : ''}>
        {svc && <SideNav svc={svc} onClose={() => setNav(false)} />}
        <main>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/vpc" element={<VpcDashboard />} />
            <Route path="/vpc/vpcs" element={<V.Vpcs />} />
            <Route path="/vpc/create-vpc" element={<CreateVpcWizard />} />
            <Route path="/vpc/subnets" element={<V.Subnets />} />
            <Route path="/vpc/route-tables" element={<V.RouteTables />} />
            <Route path="/vpc/igws" element={<V.InternetGateways />} />
            <Route path="/vpc/eigws" element={<V.EgressOnlyGateways />} />
            <Route path="/vpc/dhcp" element={<V.DhcpOptions />} />
            <Route path="/vpc/eips" element={<E.ElasticIps />} />
            <Route path="/vpc/prefix-lists" element={<V.PrefixLists />} />
            <Route path="/vpc/endpoints" element={<V.Endpoints />} />
            <Route path="/vpc/nat" element={<V.NatGateways />} />
            <Route path="/vpc/peering" element={<V.Peering />} />
            <Route path="/vpc/nacls" element={<S.NetworkAcls />} />
            <Route path="/vpc/security-groups" element={<S.SecurityGroups />} />
            <Route path="/vpc/firewalls" element={<F.Firewalls />} />
            <Route path="/vpc/firewall-policies" element={<F.Policies />} />
            <Route path="/vpc/rule-groups" element={<F.RuleGroups />} />
            <Route path="/ec2" element={<Ec2Dashboard />} />
            <Route path="/ec2/instances" element={<I.Instances />} />
            <Route path="/ec2/launch" element={<Launch />} />
            <Route path="/ec2/connect/:id" element={<Connect />} />
            <Route path="/ec2/instance-types" element={<E.InstanceTypes />} />
            <Route path="/ec2/amis" element={<E.Amis />} />
            <Route path="/ec2/volumes" element={<E.Volumes />} />
            <Route path="/ec2/snapshots" element={<E.Snapshots />} />
            <Route path="/ec2/security-groups" element={<S.SecurityGroups />} />
            <Route path="/ec2/eips" element={<E.ElasticIps />} />
            <Route path="/ec2/key-pairs" element={<E.KeyPairs />} />
            <Route path="/ec2/enis" element={<E.NetworkInterfaces />} />
            <Route path="/ec2/load-balancers" element={<L.LoadBalancers />} />
            <Route path="/ec2/create-lb" element={<CreateLoadBalancer />} />
            <Route path="/ec2/target-groups" element={<L.TargetGroups />} />
            <Route path="/rds" element={<R.RdsDashboard />} />
            <Route path="/rds/databases" element={<R.Databases />} />
            <Route path="/rds/create" element={<R.CreateDatabase />} />
            <Route path="/rds/snapshots" element={<R.Snapshots />} />
            <Route path="/rds/subnet-groups" element={<R.SubnetGroups />} />
            <Route path="/rds/parameter-groups" element={<R.ParameterGroups />} />
            <Route path="/docdb" element={<D.DocDbDashboard />} />
            <Route path="/docdb/clusters" element={<D.Clusters />} />
            <Route path="/docdb/create" element={<D.CreateCluster />} />
            <Route path="/docdb/instances" element={<D.Instances />} />
            <Route path="*" element={<div className="page"><h1>Page not found</h1><p className="muted"><Link to="/">Back to Console Home</Link></p></div>} />
          </Routes>
        </main>
      </div>
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <UIProvider>
      <Shell />
    </UIProvider>
  </BrowserRouter>,
);
