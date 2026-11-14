import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { docdb } from '../api';
import { deleteAction } from '../common';
import { Alert, Container, Copy, KV, Modal, ResourcePage, Select, SimpleTable, Status, Tabs, useUI } from '../ui';
import { ResourcesPanel } from './dashboards';
import { Connectivity, DB_CLASSES, LocalEndpointCell, dbPlane, validId, validPassword } from './rds';

const VERSIONS = ['5.0.0', '4.0.0'];
const isDoc = (x: any) => x.Engine === 'docdb';
const clusters = async () => ((await docdb('DescribeDBClusters')).DBClusters || []).filter(isDoc);
const instances = async () => ((await docdb('DescribeDBInstances')).DBInstances || []).filter(isDoc);

/* ---------------- Dashboard ---------------- */

export function DocDbDashboard() {
  const nav = useNavigate();
  return (
    <div className="page">
      <div className="page-head"><h1>DocumentDB Dashboard</h1></div>
      <ResourcesPanel title="Resources" desc="You are using the following Amazon DocumentDB resources in your local lab:" items={[
        ['Clusters (available)', '/docdb/clusters', async () => (await clusters()).filter((c: any) => c.Status === 'available').length],
        ['Clusters', '/docdb/clusters', async () => (await clusters()).length],
        ['Instances', '/docdb/instances', async () => (await instances()).length],
      ]} />
      <Container
        title="Create cluster"
        desc="Run a MongoDB-compatible document database on this machine and connect to it with mongosh or any MongoDB driver."
        footer={<span className="muted" style={{ margin: 0 }}>Note: lab limit is db.t3.medium per instance.</span>}
        footerAlign="left"
      >
        <button className="btn primary" onClick={() => nav('/docdb/create')}>Create cluster</button>
      </Container>
    </div>
  );
}

/* ---------------- Clusters ---------------- */

export function Clusters() {
  const ui = useUI();
  const nav = useNavigate();
  return (
    <ResourcePage<any>
      title="Clusters"
      desc="Each cluster is a real MongoDB-compatible server running in a container, published on localhost."
      load={async () => {
        // The engine leaves DBClusterMembers empty, so members come from the instance list.
        const [list, insts, plane] = await Promise.all([clusters(), instances(), dbPlane()]);
        return list.map((c: any) => ({
          ...c,
          _local: plane[`docdb:${c.DBClusterIdentifier}`],
          DBClusterMembers: c.DBClusterMembers?.length ? c.DBClusterMembers : insts.filter((i: any) => i.DBClusterIdentifier === c.DBClusterIdentifier).map((i: any, n: number) => ({ DBInstanceIdentifier: i.DBInstanceIdentifier, IsClusterWriter: n === 0 })),
        }));
      }}
      rowKey={(c) => c.DBClusterIdentifier}
      poll={5000}
      gone={(c) => c.Status === 'deleting'}
      cols={[
        { h: 'Cluster identifier', r: (c) => <Copy text={c.DBClusterIdentifier} />, s: (c) => c.DBClusterIdentifier },
        { h: 'Status', r: (c) => <Status s={c.Status} />, s: (c) => c.Status },
        { h: 'Engine version', r: (c) => c.EngineVersion || '-' },
        { h: 'Instances', r: (c) => (c.DBClusterMembers || []).length },
        { h: 'Localhost endpoint', r: (c) => <LocalEndpointCell ep={c._local} /> },
      ]}
      create={{ label: 'Create cluster', run: () => nav('/docdb/create') }}
      actions={[
        {
          label: 'Connect',
          enabled: (s) => s.length === 1,
          run: ([c]) => ui.modal((close) => (
            <Modal wide title={`Connect · ${c.DBClusterIdentifier}`} onClose={close} footer={<button className="btn primary" onClick={close}>Close</button>}>
              <Connectivity engine="docdb" user={c.MasterUsername} ep={c._local} internal={{ Address: c.Endpoint, Port: c.Port }} />
            </Modal>
          )),
        },
        {
          label: 'Add instance',
          divider: true,
          enabled: (s) => s.length === 1 && s[0].Status === 'available',
          run: ([c]) => ui.form({
            title: `Add instance · ${c.DBClusterIdentifier}`,
            submit: 'Add instance',
            fields: [
              { k: 'id', label: 'Instance identifier', required: true, def: `${c.DBClusterIdentifier}-${(c.DBClusterMembers || []).length + 1}` },
              { k: 'cls', label: 'Instance class', type: 'select', def: 'db.t3.medium', options: DB_CLASSES.map((x) => ({ value: x, label: x })) },
            ],
            run: (x) => (validId(x.id), docdb('CreateDBInstance', { DBClusterIdentifier: c.DBClusterIdentifier, DBInstanceIdentifier: x.id, DBInstanceClass: x.cls, Engine: 'docdb' })),
          }).then((ok) => ok && 'Instance added'),
        },
        {
          label: 'Change master password',
          enabled: (s) => s.length === 1 && s[0].Status === 'available',
          run: ([c]) => ui.form({
            title: `Change master password · ${c.DBClusterIdentifier}`,
            submit: 'Modify cluster',
            fields: [{ k: 'pw', label: 'New master password', type: 'password', required: true }, { k: 'pw2', label: 'Confirm password', type: 'password', required: true }],
            run: (x) => (validPassword(x.pw, x.pw2), docdb('ModifyDBCluster', { DBClusterIdentifier: c.DBClusterIdentifier, MasterUserPassword: x.pw, ApplyImmediately: true })),
          }).then((ok) => ok && 'Password changed'),
        },
        deleteAction(ui, 'Delete', (c: any) => c.DBClusterIdentifier, async (c) => {
          // A cluster can only be deleted once its instances are gone.
          for (const m of c.DBClusterMembers || []) await docdb('DeleteDBInstance', { DBInstanceIdentifier: m.DBInstanceIdentifier }).catch(() => {});
          await docdb('DeleteDBCluster', { DBClusterIdentifier: c.DBClusterIdentifier, SkipFinalSnapshot: true });
        }, <p className="muted">Its instances are deleted too, along with all data in the cluster.</p>),
      ]}
      detailTitle={(c) => c.DBClusterIdentifier}
      detail={(c) => <Tabs tabs={[
        ['Connectivity & security', <Connectivity key="c" engine="docdb" user={c.MasterUsername} ep={c._local} internal={{ Address: c.Endpoint, Port: c.Port }} />],
        ['Configuration', <KV key="k" cols={4} items={[
          ['Cluster ID', c.DBClusterIdentifier], ['Status', <Status s={c.Status} />], ['Engine version', c.EngineVersion || '-'], ['Port', c.Port ?? '-'],
          ['Master username', c.MasterUsername], ['Reader endpoint', c.ReaderEndpoint || '-'], ['Subnet group', c.DBSubnetGroup || '-'], ['Created', c.ClusterCreateTime ? new Date(c.ClusterCreateTime).toLocaleString() : '-'],
        ]} />],
        ['Instances', <SimpleTable key="i" rows={c.DBClusterMembers || []} cols={[
          ['Instance', (m: any) => m.DBInstanceIdentifier],
          ['Role', (m: any) => (m.IsClusterWriter ? 'Primary' : 'Replica')],
        ]} empty="No instances. Add one to serve traffic." />],
      ]} />}
    />
  );
}

/* ---------------- Create cluster ---------------- */

export function CreateCluster() {
  const nav = useNavigate();
  const [f, setF] = useState({ id: 'docdb-cluster-1', version: VERSIONS[0], user: 'docdbadmin', pw: '', pw2: '', cls: 'db.t3.medium', count: '1' });
  const set = (p: Partial<typeof f>) => setF((o) => ({ ...o, ...p }));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const create = async () => {
    setErr('');
    try {
      validId(f.id);
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,62}$/.test(f.user)) throw new Error('Master username: start with a letter; letters and digits only.');
      validPassword(f.pw, f.pw2);
      setBusy(true);
      await docdb('CreateDBCluster', { DBClusterIdentifier: f.id, Engine: 'docdb', EngineVersion: f.version, MasterUsername: f.user, MasterUserPassword: f.pw });
      for (let i = 1; i <= Number(f.count); i++) {
        await docdb('CreateDBInstance', { DBClusterIdentifier: f.id, DBInstanceIdentifier: i === 1 ? f.id : `${f.id}-${i}`, DBInstanceClass: f.cls, Engine: 'docdb' });
      }
      nav(`/docdb/clusters?q=${encodeURIComponent(f.id)}`);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head"><div><h1>Create Amazon DocumentDB cluster</h1><p className="muted">A MongoDB-compatible server in a container. Once it's available it's published on localhost.</p></div></div>
      <Container title="Configuration">
        <div className="grid2">
          <label className="field"><span>Cluster identifier</span><input value={f.id} onChange={(e) => set({ id: e.target.value.toLowerCase() })} /></label>
          <label className="field"><span>Engine version</span>
            <Select className="inp" value={f.version} onChange={(e) => set({ version: e.target.value })}>
              {VERSIONS.map((v) => <option key={v} value={v}>{v}</option>)}
            </Select>
          </label>
          <label className="field"><span>Instance class</span>
            <Select className="inp" value={f.cls} onChange={(e) => set({ cls: e.target.value })}>
              {DB_CLASSES.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </label>
          <label className="field"><span>Number of instances</span>
            <Select className="inp" value={f.count} onChange={(e) => set({ count: e.target.value })}>
              {['1', '2', '3'].map((n) => <option key={n} value={n}>{n}</option>)}
            </Select>
            <small>One primary; the rest are replicas.</small>
          </label>
        </div>
      </Container>
      <Container title="Authentication">
        <div className="grid2">
          <label className="field"><span>Master username</span><input value={f.user} onChange={(e) => set({ user: e.target.value })} /></label>
          <div />
          <label className="field"><span>Master password</span><input type="password" value={f.pw} onChange={(e) => set({ pw: e.target.value })} /><small>At least 8 characters; no /, ", @ or spaces.</small></label>
          <label className="field"><span>Confirm master password</span><input type="password" value={f.pw2} onChange={(e) => set({ pw2: e.target.value })} /></label>
        </div>
      </Container>
      {err && <Alert type="error">{err}</Alert>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn link" onClick={() => nav('/docdb/clusters')}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={create}>{busy ? 'Creating…' : 'Create cluster'}</button>
      </div>
    </div>
  );
}

/* ---------------- Instances ---------------- */

export function Instances() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Instances"
      load={instances}
      rowKey={(d) => d.DBInstanceIdentifier}
      poll={5000}
      gone={(d) => d.DBInstanceStatus === 'deleting'}
      cols={[
        { h: 'Instance identifier', r: (d) => <Copy text={d.DBInstanceIdentifier} />, s: (d) => d.DBInstanceIdentifier },
        { h: 'Cluster', r: (d) => d.DBClusterIdentifier || '-' },
        { h: 'Status', r: (d) => <Status s={d.DBInstanceStatus} /> },
        { h: 'Instance class', r: (d) => d.DBInstanceClass },
        { h: 'Availability Zone', r: (d) => d.AvailabilityZone || '-' },
      ]}
      actions={[
        {
          label: 'Modify',
          enabled: (s) => s.length === 1 && s[0].DBInstanceStatus === 'available',
          run: ([d]) => ui.form({
            title: `Modify · ${d.DBInstanceIdentifier}`,
            submit: 'Modify instance',
            fields: [{ k: 'cls', label: 'Instance class', type: 'select', def: d.DBInstanceClass, options: DB_CLASSES.map((x) => ({ value: x, label: x })) }],
            run: (x) => docdb('ModifyDBInstance', { DBInstanceIdentifier: d.DBInstanceIdentifier, DBInstanceClass: x.cls, ApplyImmediately: true }),
          }).then((ok) => ok && 'Instance modified'),
        },
        deleteAction(ui, 'Delete', (d: any) => d.DBInstanceIdentifier, (d) => docdb('DeleteDBInstance', { DBInstanceIdentifier: d.DBInstanceIdentifier })),
      ]}
      detail={(d) => <KV cols={4} items={[
        ['Instance ID', d.DBInstanceIdentifier], ['Cluster', d.DBClusterIdentifier || '-'], ['Status', <Status s={d.DBInstanceStatus} />], ['Instance class', d.DBInstanceClass],
        ['Engine version', d.EngineVersion || '-'], ['Availability Zone', d.AvailabilityZone || '-'], ['Port', d.Endpoint?.Port ?? '-'], ['Created', d.InstanceCreateTime ? new Date(d.InstanceCreateTime).toLocaleString() : '-'],
      ]} />}
    />
  );
}
