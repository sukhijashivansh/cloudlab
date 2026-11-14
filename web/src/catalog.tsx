import React from 'react';

type Family = 'compute' | 'network' | 'security' | 'storage' | 'database';
const s = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinejoin: 'round' as const, strokeLinecap: 'round' as const };

const GLYPH: Record<string, React.ReactNode> = {
  ec2: <><rect x="9" y="9" width="10" height="10" {...s} /><rect x="12" y="12" width="4" height="4" {...s} /><path d="M11.5 6v3M14 6v3M16.5 6v3M11.5 19v3M14 19v3M16.5 19v3M6 11.5h3M6 14h3M6 16.5h3M19 11.5h3M19 14h3M19 16.5h3" {...s} /></>,
  types: <><rect x="6" y="7" width="16" height="5" {...s} /><rect x="6" y="16" width="16" height="5" {...s} /><path d="M9 9.5h2M9 18.5h2" {...s} /></>,
  ami: <><path d="M14 6 22 10 14 14 6 10z" {...s} /><path d="m6 14 8 4 8-4M6 18l8 4 8-4" {...s} /></>,
  vpc: <><path d="M9 19.5h10.5a3.5 3.5 0 0 0 .4-7A5.5 5.5 0 0 0 9.3 11 4.3 4.3 0 0 0 9 19.5z" {...s} /><path d="M14 13.2v3.6M12.2 15h3.6" {...s} /></>,
  subnet: <><rect x="6" y="6" width="16" height="16" {...s} /><path d="M14 6v16M6 14h16" {...s} /></>,
  rtb: <><circle cx="8" cy="20" r="2" {...s} /><circle cx="20" cy="8" r="2" {...s} /><path d="M10 20h4a3 3 0 0 0 3-3v-3a3 3 0 0 1 3-3" {...s} /><path d="m17.5 18.5 2.5 2.5-2.5 2.5" {...s} transform="translate(0 -2.5)" /></>,
  igw: <><circle cx="14" cy="14" r="8" {...s} /><path d="M6 14h16M14 6c-3 3-3 13 0 16M14 6c3 3 3 13 0 16" {...s} /></>,
  eigw: <><circle cx="14" cy="14" r="8" {...s} /><path d="M10 14h8M15 11l3 3-3 3" {...s} /></>,
  nat: <><rect x="10" y="7" width="8" height="14" {...s} /><path d="M5 11h5M18 17h5M7 9l-2 2 2 2M21 15l2 2-2 2" {...s} /></>,
  eip: <><path d="M14 22s-6-5.5-6-10a6 6 0 0 1 12 0c0 4.5-6 10-6 10z" {...s} /><circle cx="14" cy="12" r="2" {...s} /></>,
  peering: <><circle cx="10" cy="14" r="4" {...s} /><circle cx="18" cy="14" r="4" {...s} /></>,
  endpoint: <><path d="M11 6v5M17 6v5M8.5 11h11v3a5.5 5.5 0 0 1-11 0z" {...s} /><path d="M14 19.5V23" {...s} /></>,
  dhcp: <><rect x="6" y="8" width="16" height="12" {...s} /><path d="M9 12h10M9 16h6" {...s} /></>,
  prefix: <><path d="M8 8h12M8 12h12M8 16h8M8 20h5" {...s} /></>,
  sg: <><path d="M14 6l7 3v5c0 4-3 7-7 8-4-1-7-4-7-8V9z" {...s} /><path d="m10.8 14 2.2 2.2 4.2-4.4" {...s} /></>,
  nacl: <><rect x="7" y="6" width="14" height="16" {...s} /><path d="m9.5 11 1.3 1.3 2.2-2.3M15 11h3.5M9.5 17l1.3 1.3 2.2-2.3M15 17h3.5" {...s} /></>,
  fw: <><path d="M6 8h16v12H6z" {...s} /><path d="M6 12h16M6 16h16M11 8v4M17 12v4M11 16v4" {...s} /></>,
  fwpolicy: <><path d="M9 6h7l4 4v12H9z" {...s} /><path d="M16 6v4h4M12 14h5M12 18h5" {...s} /></>,
  rules: <><path d="M8 8h12M8 14h12M8 20h12" {...s} /><circle cx="11" cy="8" r="1.6" {...s} /><circle cx="17" cy="14" r="1.6" {...s} /><circle cx="13" cy="20" r="1.6" {...s} /></>,
  ebs: <><ellipse cx="14" cy="8.5" rx="7" ry="2.5" {...s} /><path d="M7 8.5v11c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-11M7 14c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" {...s} /></>,
  snapshot: <><rect x="6" y="9" width="16" height="12" {...s} /><path d="M10 9l1.5-2.5h5L18 9" {...s} /><circle cx="14" cy="15" r="3.2" {...s} /></>,
  key: <><circle cx="10" cy="14" r="4" {...s} /><path d="M14 14h8M19 14v3M22 14v2" {...s} /></>,
  eni: <><rect x="6" y="9" width="16" height="10" {...s} /><path d="M9 19v3M13 19v3M17 19v3M10 13h8" {...s} /></>,
  elb: <><circle cx="14" cy="8" r="2.5" {...s} /><circle cx="8" cy="20" r="2.5" {...s} /><circle cx="20" cy="20" r="2.5" {...s} /><path d="M13 10.5 9 17.5M15 10.5l4 7" {...s} /></>,
  rds: <><ellipse cx="14" cy="8" rx="7" ry="2.5" {...s} /><path d="M7 8v12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V8M7 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5M7 16c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" {...s} /></>,
  dbinst: <><rect x="6" y="7" width="16" height="14" {...s} /><ellipse cx="14" cy="11.5" rx="4" ry="1.5" {...s} /><path d="M10 11.5v5c0 .8 1.8 1.5 4 1.5s4-.7 4-1.5v-5" {...s} /></>,
  docdb: <><path d="M8 6h8l4 4v12H8z" {...s} /><path d="M16 6v4h4M11 13.5c0-.8.6-1.5 1.5-1.5M11 13.5v1.2l-.8.8.8.8v1.2c0 .8.6 1.5 1.5 1.5M17 13.5c0-.8-.6-1.5-1.5-1.5M17 13.5v1.2l.8.8-.8.8v1.2c0 .8-.6 1.5-1.5 1.5" {...s} /></>,
  cluster: <><ellipse cx="14" cy="7.5" rx="4" ry="1.5" {...s} /><path d="M10 7.5v3c0 .8 1.8 1.5 4 1.5s4-.7 4-1.5v-3" {...s} /><ellipse cx="8.5" cy="16.5" rx="3.5" ry="1.3" {...s} /><path d="M5 16.5v3c0 .7 1.6 1.3 3.5 1.3s3.5-.6 3.5-1.3v-3" {...s} /><ellipse cx="19.5" cy="16.5" rx="3.5" ry="1.3" {...s} /><path d="M16 16.5v3c0 .7 1.6 1.3 3.5 1.3s3.5-.6 3.5-1.3v-3" {...s} /></>,
  dbsnap: <><ellipse cx="12" cy="8.5" rx="5.5" ry="2" {...s} /><path d="M6.5 8.5v9c0 1.1 2.5 2 5.5 2M17.5 8.5v3" {...s} /><circle cx="18.5" cy="18.5" r="3.5" {...s} /><path d="M18.5 16.8v1.7l1.1 1.1" {...s} /></>,
  subnetgrp: <><rect x="5" y="7" width="8" height="14" {...s} /><rect x="15" y="7" width="8" height="14" {...s} /><path d="M9 11v6M19 11v6" {...s} /></>,
  paramgrp: <><path d="M7 9h14M7 14h14M7 19h14" {...s} /><circle cx="11" cy="9" r="1.8" {...s} /><circle cx="17" cy="14" r="1.8" {...s} /><circle cx="10" cy="19" r="1.8" {...s} /></>,
  tg: <><circle cx="14" cy="14" r="8" {...s} /><circle cx="14" cy="14" r="4.5" {...s} /><circle cx="14" cy="14" r="1.2" fill="currentColor" /></>,
};

export function ResIcon({ glyph, family, size = 32 }: { glyph: string; family: Family; size?: number }) {
  // Tinted tile with a family-colored line glyph; colors live in styles.css (.res-icon.fam-*) so they follow the theme.
  return (
    <svg className={`res-icon fam-${family}`} width={size} height={size} viewBox="0 0 28 28" aria-hidden="true">
      <rect width="28" height="28" rx="7" fill="currentColor" fillOpacity="0.12" />
      <rect x="0.5" y="0.5" width="27" height="27" rx="6.5" fill="none" stroke="currentColor" strokeOpacity="0.22" />
      {GLYPH[glyph]}
    </svg>
  );
}

export type CatalogItem = { label: string; to: string; glyph: string; family: Family; svc: 'EC2' | 'VPC' | 'RDS' | 'DocumentDB'; desc: string };

export const CATALOG: CatalogItem[] = [
  { label: 'EC2', to: '/ec2', glyph: 'ec2', family: 'compute', svc: 'EC2', desc: 'Virtual servers in the cloud' },
  { label: 'VPC', to: '/vpc', glyph: 'vpc', family: 'network', svc: 'VPC', desc: 'Isolated cloud resources' },
  { label: 'Instances', to: '/ec2/instances', glyph: 'ec2', family: 'compute', svc: 'EC2', desc: 'Launch and manage servers' },
  { label: 'Instance Types', to: '/ec2/instance-types', glyph: 'types', family: 'compute', svc: 'EC2', desc: 'Compare sizes' },
  { label: 'AMIs', to: '/ec2/amis', glyph: 'ami', family: 'compute', svc: 'EC2', desc: 'Machine images' },
  { label: 'Volumes', to: '/ec2/volumes', glyph: 'ebs', family: 'storage', svc: 'EC2', desc: 'Elastic Block Store' },
  { label: 'Snapshots', to: '/ec2/snapshots', glyph: 'snapshot', family: 'storage', svc: 'EC2', desc: 'Point-in-time backups' },
  { label: 'Key Pairs', to: '/ec2/key-pairs', glyph: 'key', family: 'security', svc: 'EC2', desc: 'SSH credentials' },
  { label: 'Network Interfaces', to: '/ec2/enis', glyph: 'eni', family: 'network', svc: 'EC2', desc: 'Elastic network interfaces' },
  { label: 'Load Balancers', to: '/ec2/load-balancers', glyph: 'elb', family: 'network', svc: 'EC2', desc: 'Application and Network LBs' },
  { label: 'Target Groups', to: '/ec2/target-groups', glyph: 'tg', family: 'network', svc: 'EC2', desc: 'Route to registered targets' },
  { label: 'Your VPCs', to: '/vpc/vpcs', glyph: 'vpc', family: 'network', svc: 'VPC', desc: 'Virtual networks' },
  { label: 'Subnets', to: '/vpc/subnets', glyph: 'subnet', family: 'network', svc: 'VPC', desc: 'IP ranges per AZ' },
  { label: 'Route Tables', to: '/vpc/route-tables', glyph: 'rtb', family: 'network', svc: 'VPC', desc: 'Where traffic goes' },
  { label: 'Internet Gateways', to: '/vpc/igws', glyph: 'igw', family: 'network', svc: 'VPC', desc: 'Connect VPCs to the internet' },
  { label: 'Egress-only Gateways', to: '/vpc/eigws', glyph: 'eigw', family: 'network', svc: 'VPC', desc: 'Outbound-only IPv6' },
  { label: 'NAT Gateways', to: '/vpc/nat', glyph: 'nat', family: 'network', svc: 'VPC', desc: 'Private subnet egress' },
  { label: 'Elastic IPs', to: '/vpc/eips', glyph: 'eip', family: 'network', svc: 'VPC', desc: 'Static public addresses' },
  { label: 'Peering Connections', to: '/vpc/peering', glyph: 'peering', family: 'network', svc: 'VPC', desc: 'Connect two VPCs' },
  { label: 'Endpoints', to: '/vpc/endpoints', glyph: 'endpoint', family: 'network', svc: 'VPC', desc: 'Private service access' },
  { label: 'DHCP Option Sets', to: '/vpc/dhcp', glyph: 'dhcp', family: 'network', svc: 'VPC', desc: 'DNS and domain settings' },
  { label: 'Managed Prefix Lists', to: '/vpc/prefix-lists', glyph: 'prefix', family: 'network', svc: 'VPC', desc: 'Reusable CIDR sets' },
  { label: 'Security Groups', to: '/vpc/security-groups', glyph: 'sg', family: 'security', svc: 'VPC', desc: 'Stateful instance firewalls' },
  { label: 'Network ACLs', to: '/vpc/nacls', glyph: 'nacl', family: 'security', svc: 'VPC', desc: 'Stateless subnet rules' },
  { label: 'Network Firewall', to: '/vpc/firewalls', glyph: 'fw', family: 'security', svc: 'VPC', desc: 'Managed network inspection' },
  { label: 'Firewall Policies', to: '/vpc/firewall-policies', glyph: 'fwpolicy', family: 'security', svc: 'VPC', desc: 'Rule group ordering' },
  { label: 'Firewall Rule Groups', to: '/vpc/rule-groups', glyph: 'rules', family: 'security', svc: 'VPC', desc: 'Suricata, domain, 5-tuple' },
  { label: 'RDS', to: '/rds', glyph: 'rds', family: 'database', svc: 'RDS', desc: 'Managed relational databases' },
  { label: 'Databases', to: '/rds/databases', glyph: 'dbinst', family: 'database', svc: 'RDS', desc: 'PostgreSQL, MySQL and MariaDB' },
  { label: 'DB Snapshots', to: '/rds/snapshots', glyph: 'dbsnap', family: 'database', svc: 'RDS', desc: 'Backups you can restore' },
  { label: 'DB Subnet Groups', to: '/rds/subnet-groups', glyph: 'subnetgrp', family: 'database', svc: 'RDS', desc: 'Subnets a database can use' },
  { label: 'Parameter Groups', to: '/rds/parameter-groups', glyph: 'paramgrp', family: 'database', svc: 'RDS', desc: 'Engine configuration' },
  { label: 'DocumentDB', to: '/docdb', glyph: 'docdb', family: 'database', svc: 'DocumentDB', desc: 'MongoDB-compatible document database' },
  { label: 'Clusters', to: '/docdb/clusters', glyph: 'cluster', family: 'database', svc: 'DocumentDB', desc: 'MongoDB-compatible clusters' },
  { label: 'Cluster Instances', to: '/docdb/instances', glyph: 'dbinst', family: 'database', svc: 'DocumentDB', desc: 'Compute in a cluster' },
];

/** Paths that are aliases of a catalog entry (same page under the other service). */
const ALIAS: Record<string, string> = { '/ec2/security-groups': '/vpc/security-groups', '/ec2/eips': '/vpc/eips', '/ec2/launch': '/ec2/instances', '/ec2/create-lb': '/ec2/load-balancers', '/vpc/create-vpc': '/vpc/vpcs', '/rds/create': '/rds/databases', '/docdb/create': '/docdb/clusters' };

export const catalogFor = (path: string) => {
  const p = path.startsWith('/ec2/connect/') ? '/ec2/instances' : ALIAS[path] || path;
  return CATALOG.find((c) => c.to === p);
};

const KEY = 'cloudlab-recent';
export function recordVisit(path: string) {
  const item = catalogFor(path);
  if (!item) return;
  try {
    const list: string[] = JSON.parse(localStorage.getItem(KEY) || '[]');
    localStorage.setItem(KEY, JSON.stringify([item.to, ...list.filter((x) => x !== item.to)].slice(0, 12)));
  } catch {}
}
export function recentVisits(): CatalogItem[] {
  try {
    return (JSON.parse(localStorage.getItem(KEY) || '[]') as string[]).map((p) => CATALOG.find((c) => c.to === p)!).filter(Boolean);
  } catch {
    return [];
  }
}
