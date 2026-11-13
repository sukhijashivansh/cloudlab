import React from 'react';
import { ec2, nameOf } from './api';
import { Action, Alert, useUI } from './ui';

type UI = ReturnType<typeof useUI>;

export function deleteAction<T>(ui: UI, label: string, idOf: (x: T) => string, del: (x: T) => Promise<any>, extra?: React.ReactNode): Action<T> {
  return {
    label,
    run: async (sel) => {
      const ids = sel.map(idOf);
      const ok = await ui.confirm(label, <>
        <p>Delete the following resource{ids.length > 1 ? 's' : ''}? This can't be undone.</p>
        <ul>{ids.map((i) => <li key={i}><code>{i}</code></li>)}</ul>
        {extra}
      </>, 'Delete');
      if (!ok) return;
      for (const x of sel) await del(x);
      return `Deleted ${ids.join(', ')}`;
    },
  };
}

export function renameAction<T extends { Tags?: any[] }>(ui: UI, idOf: (x: T) => string): Action<T> {
  return {
    label: 'Manage tags',
    enabled: (s) => s.length === 1,
    run: async ([x], reload) => {
      const tags = (x.Tags || []).filter((t: any) => t.Key !== 'Name');
      await ui.form({
        title: `Manage tags · ${idOf(x)}`,
        submit: 'Save',
        fields: [
          { k: 'name', label: 'Name', def: nameOf(x) },
          { k: 'tags', label: 'Other tags', type: 'textarea', help: 'One per line: key=value', def: tags.map((t: any) => `${t.Key}=${t.Value}`).join('\n') },
        ],
        run: async (v) => {
          const next = [{ Key: 'Name', Value: v.name }, ...String(v.tags).split('\n').filter((l) => l.includes('=')).map((l) => {
            const i = l.indexOf('=');
            return { Key: l.slice(0, i).trim(), Value: l.slice(i + 1).trim() };
          })];
          const old = (x.Tags || []).filter((t: any) => !next.some((n) => n.Key === t.Key));
          if (old.length) await ec2('DeleteTags', { Resources: [idOf(x)], Tags: old.map((t: any) => ({ Key: t.Key })) });
          await ec2('CreateTags', { Resources: [idOf(x)], Tags: next.filter((t) => t.Key) });
        },
      });
      reload();
    },
  };
}

export const ago = (d?: string | Date) => {
  if (!d) return '-';
  const s = (Date.now() - new Date(d).getTime()) / 1000;
  if (s < 60) return `${Math.max(0, Math.round(s))}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

// Shared protocol presets for security group / NACL editors.
export const RULE_PRESETS: Record<string, { proto: string; from?: number; to?: number }> = {
  'Custom TCP': { proto: 'tcp' },
  'Custom UDP': { proto: 'udp' },
  'Custom ICMP': { proto: 'icmp', from: -1, to: -1 },
  'All traffic': { proto: '-1' },
  'All TCP': { proto: 'tcp', from: 0, to: 65535 },
  'All UDP': { proto: 'udp', from: 0, to: 65535 },
  'All ICMP': { proto: 'icmp', from: -1, to: -1 },
  SSH: { proto: 'tcp', from: 22, to: 22 },
  HTTP: { proto: 'tcp', from: 80, to: 80 },
  HTTPS: { proto: 'tcp', from: 443, to: 443 },
  DNS: { proto: 'udp', from: 53, to: 53 },
  'MySQL/Aurora': { proto: 'tcp', from: 3306, to: 3306 },
  PostgreSQL: { proto: 'tcp', from: 5432, to: 5432 },
  Redis: { proto: 'tcp', from: 6379, to: 6379 },
  RDP: { proto: 'tcp', from: 3389, to: 3389 },
};

export function presetFor(proto: string, from?: number, to?: number) {
  const p = proto === '6' ? 'tcp' : proto === '17' ? 'udp' : proto === '1' ? 'icmp' : proto;
  for (const [k, v] of Object.entries(RULE_PRESETS)) {
    if (k.startsWith('Custom')) continue;
    if (v.proto === p && (v.from === undefined || (v.from === from && v.to === to))) return k;
  }
  return p === 'udp' ? 'Custom UDP' : p === 'icmp' ? 'Custom ICMP' : p === '-1' ? 'All traffic' : 'Custom TCP';
}

export const portText = (proto: string, from?: number, to?: number) =>
  proto === '-1' || proto === 'icmp' || proto === '1' ? 'All' : from === to ? String(from) : `${from}-${to}`;

export const ControlPlaneNote = ({ what }: { what: string }) => (
  <Alert type="info">
    <b>Lab note:</b> {what} are stored and validated with real AWS API semantics, but are not enforced on container traffic.
  </Alert>
);
