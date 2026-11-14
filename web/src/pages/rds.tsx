import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ec2, getJson, rds } from '../api';
import { ago, deleteAction } from '../common';
import { Alert, Container, Copy, KV, Modal, ResourcePage, Select, SimpleTable, Status, Tabs, useUI } from '../ui';
import { ResourcesPanel } from './dashboards';

export const DB_CLASSES = ['db.t3.micro', 'db.t3.small', 'db.t3.medium', 'db.t4g.micro', 'db.t4g.small', 'db.t4g.medium'];
const ENGINES = [
  { id: 'postgres', label: 'PostgreSQL', user: 'postgres', desc: 'The open source object-relational database.' },
  { id: 'mysql', label: 'MySQL', user: 'admin', desc: 'The most popular open source relational database.' },
  { id: 'mariadb', label: 'MariaDB', user: 'admin', desc: 'Community-developed fork of MySQL.' },
];
const engineLabel = (e?: string) => ENGINES.find((x) => x.id === e)?.label || e || '-';

/** Localhost forwarders from the console server's DB plane, keyed "rds:<id>" or "docdb:<id>". */
export type LocalEndpoint = { state: string; host: string; port: number; message?: string };
export const dbPlane = (): Promise<Record<string, LocalEndpoint>> => getJson('/api/db-plane').catch(() => ({}));

export const validId = (id: string) => {
  if (!/^[a-zA-Z][a-zA-Z0-9-]{0,62}$/.test(id) || /--|-$/.test(id)) throw new Error('Identifier: start with a letter; letters, digits and single hyphens only; no trailing hyphen.');
};
export const validPassword = (pw: string, again?: string) => {
  if (pw.length < 8) throw new Error('Master password must be at least 8 characters.');
  if (/[/"@\s]/.test(pw)) throw new Error('Master password can\'t contain /, ", @ or spaces.');
  if (again !== undefined && pw !== again) throw new Error('Passwords don\'t match.');
};

export function LocalEndpointCell({ ep }: { ep?: LocalEndpoint }) {
  if (!ep) return <span className="muted">-</span>;
  if (ep.state !== 'active') return <Status s={ep.state === 'stopped' ? 'stopped' : 'pending'} />;
  return <Copy text={`${ep.host}:${ep.port}`} />;
}

export function connectCommand(engine: string, user: string, ep: LocalEndpoint, dbName?: string) {
  if (engine === 'docdb') return `mongosh "mongodb://${user}@${ep.host}:${ep.port}/?authSource=admin&directConnection=true"`;
  if (engine.includes('postgres')) return `psql "postgresql://${user}@${ep.host}:${ep.port}/${dbName || 'postgres'}"`;
  return `mysql -h 127.0.0.1 -P ${ep.port} -u ${user} -p${dbName ? ` ${dbName}` : ''}`;
}

export function Connectivity({ engine, user, ep, internal, dbName }: { engine: string; user: string; ep?: LocalEndpoint; internal?: { Address?: string; Port?: number }; dbName?: string }) {
  return (
    <>
      <KV cols={3} items={[
        ['Endpoint on this machine', <LocalEndpointCell ep={ep} />],
        ['Engine endpoint (Docker network)', internal?.Address ? `${internal.Address}:${internal.Port}` : '-'],
        ['Master username', user],
      ]} />
      {ep?.state === 'active' ? (
        <>
          <p className="muted" style={{ margin: '14px 0 6px' }}>Connect from your terminal; it prompts for the master password:</p>
          <pre className="console">{connectCommand(engine, user, ep, dbName)}</pre>
        </>
      ) : (
        <Alert type="info">{ep?.message || 'The localhost endpoint appears a few seconds after the database becomes available.'}</Alert>
      )}
    </>
  );
}

/* ---------------- Dashboard ---------------- */

const isRds = (d: any) => d.Engine !== 'docdb';
const rdsInstances = async () => ((await rds('DescribeDBInstances')).DBInstances || []).filter(isRds);

export function RdsDashboard() {
  const nav = useNavigate();
  return (
    <div className="page">
      <div className="page-head"><h1>RDS Dashboard</h1></div>
      <ResourcesPanel title="Resources" desc="You are using the following Amazon RDS resources in your local lab:" items={[
        ['DB instances (available)', '/rds/databases', async () => (await rdsInstances()).filter((d: any) => d.DBInstanceStatus === 'available').length],
        ['DB instances', '/rds/databases', async () => (await rdsInstances()).length],
        ['Snapshots', '/rds/snapshots', async () => ((await rds('DescribeDBSnapshots')).DBSnapshots || []).length],
        ['Subnet groups', '/rds/subnet-groups', async () => ((await rds('DescribeDBSubnetGroups')).DBSubnetGroups || []).length],
        ['Parameter groups', '/rds/parameter-groups', async () => ((await rds('DescribeDBParameterGroups')).DBParameterGroups || []).length],
      ]} />
      <Container
        title="Create database"
        desc="Run a real PostgreSQL, MySQL or MariaDB server on this machine and connect to it from localhost."
        footer={<span className="muted" style={{ margin: 0 }}>Note: lab limit is db.t3.medium and 30 GiB of storage.</span>}
        footerAlign="left"
      >
        <button className="btn primary" onClick={() => nav('/rds/create')}>Create database</button>
      </Container>
    </div>
  );
}

/* ---------------- Databases ---------------- */

export function Databases() {
  const ui = useUI();
  const nav = useNavigate();
  const showConnect = (d: any) => ui.modal((close) => (
    <Modal wide title={`Connect · ${d.DBInstanceIdentifier}`} onClose={close} footer={<button className="btn primary" onClick={close}>Close</button>}>
      <Connectivity engine={d.Engine} user={d.MasterUsername} ep={d._local} internal={d.Endpoint} dbName={d.DBName} />
    </Modal>
  ));
  return (
    <ResourcePage<any>
      title="Databases"
      desc="Each database is a real server running in a container, published on localhost."
      load={async () => {
        const [list, plane] = await Promise.all([rdsInstances(), dbPlane()]);
        return list.map((d: any) => ({ ...d, _local: plane[`rds:${d.DBInstanceIdentifier}`] }));
      }}
      rowKey={(d) => d.DBInstanceIdentifier}
      poll={5000}
      facet={{ label: 'Database state', of: (d) => d.DBInstanceStatus, values: ['available', 'creating', 'stopped', 'modifying', 'backing-up', 'rebooting'] }}
      gone={(d) => d.DBInstanceStatus === 'deleting'}
      cols={[
        { h: 'DB identifier', r: (d) => <Copy text={d.DBInstanceIdentifier} />, s: (d) => d.DBInstanceIdentifier },
        { h: 'Status', r: (d) => <Status s={d.DBInstanceStatus} />, s: (d) => d.DBInstanceStatus },
        { h: 'Engine', r: (d) => `${engineLabel(d.Engine)} ${d.EngineVersion}` },
        { h: 'Size', r: (d) => d.DBInstanceClass },
        { h: 'Localhost endpoint', r: (d) => <LocalEndpointCell ep={d._local} /> },
        { h: 'Storage', r: (d) => `${d.AllocatedStorage} GiB` },
      ]}
      create={{ label: 'Create database', run: () => nav('/rds/create') }}
      actions={[
        { label: 'Connect', enabled: (s) => s.length === 1, run: ([d]) => showConnect(d) },
        { label: 'Stop', divider: true, enabled: (s) => s.length > 0 && s.every((d) => d.DBInstanceStatus === 'available'), run: async (sel) => { for (const d of sel) await rds('StopDBInstance', { DBInstanceIdentifier: d.DBInstanceIdentifier }); return 'Stopping'; } },
        { label: 'Start', enabled: (s) => s.length > 0 && s.every((d) => d.DBInstanceStatus === 'stopped'), run: async (sel) => { for (const d of sel) await rds('StartDBInstance', { DBInstanceIdentifier: d.DBInstanceIdentifier }); return 'Starting'; } },
        { label: 'Reboot', enabled: (s) => s.length === 1 && s[0].DBInstanceStatus === 'available', run: async ([d]) => (await rds('RebootDBInstance', { DBInstanceIdentifier: d.DBInstanceIdentifier }), 'Rebooting') },
        {
          label: 'Modify',
          divider: true,
          enabled: (s) => s.length === 1 && s[0].DBInstanceStatus === 'available',
          run: ([d]) => ui.form({
            title: `Modify · ${d.DBInstanceIdentifier}`,
            submit: 'Modify DB instance',
            fields: [
              { k: 'cls', label: 'DB instance class', type: 'select', def: d.DBInstanceClass, options: DB_CLASSES.map((x) => ({ value: x, label: x })) },
              { k: 'storage', label: 'Allocated storage (GiB)', type: 'number', def: String(d.AllocatedStorage), help: 'Storage can only grow. Lab limit: 30 GiB.' },
              { k: 'pw', label: 'New master password', type: 'password', help: 'Leave empty to keep the current password.' },
            ],
            run: (x) => {
              if (x.pw) validPassword(x.pw);
              if (Number(x.storage) < d.AllocatedStorage) throw new Error('Storage can only grow.');
              return rds('ModifyDBInstance', {
                DBInstanceIdentifier: d.DBInstanceIdentifier, ApplyImmediately: true,
                DBInstanceClass: x.cls !== d.DBInstanceClass ? x.cls : undefined,
                AllocatedStorage: Number(x.storage) !== d.AllocatedStorage ? Number(x.storage) : undefined,
                MasterUserPassword: x.pw || undefined,
              });
            },
          }).then((ok) => ok && 'Modification applied'),
        },
        {
          label: 'Take snapshot',
          enabled: (s) => s.length === 1 && s[0].DBInstanceStatus === 'available',
          run: ([d]) => ui.form({
            title: `Take snapshot · ${d.DBInstanceIdentifier}`,
            submit: 'Take snapshot',
            fields: [{ k: 'id', label: 'Snapshot name', required: true, def: `${d.DBInstanceIdentifier}-${new Date().toISOString().slice(0, 10)}` }],
            run: (x) => (validId(x.id), rds('CreateDBSnapshot', { DBInstanceIdentifier: d.DBInstanceIdentifier, DBSnapshotIdentifier: x.id })),
          }).then((ok) => ok && 'Snapshot started'),
        },
        deleteAction(ui, 'Delete', (d: any) => d.DBInstanceIdentifier,
          (d) => rds('DeleteDBInstance', { DBInstanceIdentifier: d.DBInstanceIdentifier, SkipFinalSnapshot: true, DeleteAutomatedBackups: true }),
          <p className="muted">The database container and its data are removed. Take a snapshot first if you want to keep the data.</p>),
      ]}
      detailTitle={(d) => d.DBInstanceIdentifier}
      detail={(d) => <Tabs tabs={[
        ['Connectivity & security', <Connectivity key="c" engine={d.Engine} user={d.MasterUsername} ep={d._local} internal={d.Endpoint} dbName={d.DBName} />],
        ['Configuration', <KV key="k" cols={4} items={[
          ['DB instance ID', d.DBInstanceIdentifier], ['Engine', engineLabel(d.Engine)], ['Engine version', d.EngineVersion], ['Status', <Status s={d.DBInstanceStatus} />],
          ['Instance class', d.DBInstanceClass], ['Storage', `${d.AllocatedStorage} GiB ${d.StorageType || ''}`], ['Initial database', d.DBName || '-'], ['Port', d.Endpoint?.Port ?? '-'],
          ['Subnet group', d.DBSubnetGroup?.DBSubnetGroupName || '-'], ['Parameter group', (d.DBParameterGroups || []).map((p: any) => p.DBParameterGroupName).join(', ') || '-'], ['Availability Zone', d.AvailabilityZone || '-'], ['Created', d.InstanceCreateTime ? new Date(d.InstanceCreateTime).toLocaleString() : '-'],
        ]} />],
      ]} />}
    />
  );
}

/* ---------------- Create database ---------------- */

export function CreateDatabase() {
  const nav = useNavigate();
  const [f, setF] = useState({ engine: 'postgres', version: '', id: 'database-1', user: 'postgres', pw: '', pw2: '', cls: 'db.t3.micro', storage: '20', dbName: '', subnetGroup: '', paramGroup: '' });
  const set = (p: Partial<typeof f>) => setF((o) => ({ ...o, ...p }));
  const [versions, setVersions] = useState<any[]>([]);
  const [groups, setGroups] = useState<{ subnets: any[]; params: any[] }>({ subnets: [], params: [] });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    setVersions([]);
    Promise.all([rds('DescribeDBEngineVersions', { Engine: f.engine }), rds('DescribeDBEngineVersions', { Engine: f.engine, DefaultOnly: true })]).then(([all, def]) => {
      const v = all.DBEngineVersions || [];
      setVersions(v);
      set({ version: def.DBEngineVersions?.[0]?.EngineVersion || v[v.length - 1]?.EngineVersion || '', paramGroup: '' });
    }).catch(() => {});
  }, [f.engine]);
  useEffect(() => {
    Promise.all([rds('DescribeDBSubnetGroups'), rds('DescribeDBParameterGroups')])
      .then(([s, p]) => setGroups({ subnets: s.DBSubnetGroups || [], params: p.DBParameterGroups || [] })).catch(() => {});
  }, []);
  const family = versions.find((v) => v.EngineVersion === f.version)?.DBParameterGroupFamily;
  const pickEngine = (id: string) => set({ engine: id, user: f.user === ENGINES.find((e) => e.id === f.engine)?.user ? ENGINES.find((e) => e.id === id)!.user : f.user });

  const create = async () => {
    setErr('');
    try {
      validId(f.id);
      if (!/^[a-zA-Z][a-zA-Z0-9_]{0,15}$/.test(f.user)) throw new Error('Master username: start with a letter; letters, digits and underscores; up to 16 characters.');
      validPassword(f.pw, f.pw2);
      if (f.dbName && !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(f.dbName)) throw new Error('Initial database name: start with a letter; letters, digits and underscores.');
      if (Number(f.storage) < 20 || Number(f.storage) > 30) throw new Error('Allocated storage: 20 to 30 GiB in the lab.');
      setBusy(true);
      await rds('CreateDBInstance', {
        DBInstanceIdentifier: f.id, Engine: f.engine, EngineVersion: f.version || undefined, DBInstanceClass: f.cls,
        MasterUsername: f.user, MasterUserPassword: f.pw, AllocatedStorage: Number(f.storage), DBName: f.dbName || undefined,
        DBSubnetGroupName: f.subnetGroup || undefined, DBParameterGroupName: f.paramGroup || undefined,
      });
      nav(`/rds/databases?q=${encodeURIComponent(f.id)}`);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head"><div><h1>Create database</h1><p className="muted">A real database server in a container. Once it's available it's published on localhost.</p></div></div>
      <Container title="Engine options">
        <div className="cards">
          {ENGINES.map((e) => (
            <button key={e.id} className={`card-opt ${f.engine === e.id ? 'on' : ''}`} onClick={() => pickEngine(e.id)}><b>{e.label}</b><small>{e.desc}</small></button>
          ))}
        </div>
        <label className="field" style={{ marginTop: 16, maxWidth: 360 }}><span>Engine version</span>
          <Select className="inp" value={f.version} onChange={(e) => set({ version: e.target.value, paramGroup: '' })}>
            {versions.length === 0 && <option value="">Loading…</option>}
            {versions.map((v) => <option key={v.EngineVersion} value={v.EngineVersion}>{engineLabel(f.engine)} {v.EngineVersion}</option>)}
          </Select>
        </label>
      </Container>
      <Container title="Settings">
        <div className="grid2">
          <label className="field"><span>DB instance identifier</span><input value={f.id} onChange={(e) => set({ id: e.target.value.toLowerCase() })} /><small>Unique name for this database.</small></label>
          <label className="field"><span>Master username</span><input value={f.user} onChange={(e) => set({ user: e.target.value })} /></label>
          <label className="field"><span>Master password</span><input type="password" value={f.pw} onChange={(e) => set({ pw: e.target.value })} /><small>At least 8 characters; no /, ", @ or spaces.</small></label>
          <label className="field"><span>Confirm master password</span><input type="password" value={f.pw2} onChange={(e) => set({ pw2: e.target.value })} /></label>
        </div>
      </Container>
      <Container title="Instance configuration">
        <div className="grid3">
          <label className="field"><span>DB instance class</span>
            <Select className="inp" value={f.cls} onChange={(e) => set({ cls: e.target.value })}>
              {DB_CLASSES.map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </label>
          <label className="field"><span>Allocated storage (GiB)</span><input type="number" min={20} max={30} value={f.storage} onChange={(e) => set({ storage: e.target.value })} /><small>20 to 30 GiB in the lab.</small></label>
          <label className="field"><span>Initial database name</span><input value={f.dbName} placeholder="Optional" onChange={(e) => set({ dbName: e.target.value })} /></label>
        </div>
      </Container>
      <Container title="Additional configuration">
        <div className="grid2">
          <label className="field"><span>DB subnet group</span>
            <Select className="inp" value={f.subnetGroup} onChange={(e) => set({ subnetGroup: e.target.value })}>
              <option value="">default</option>
              {groups.subnets.map((g) => <option key={g.DBSubnetGroupName} value={g.DBSubnetGroupName}>{g.DBSubnetGroupName}</option>)}
            </Select>
          </label>
          <label className="field"><span>DB parameter group</span>
            <Select className="inp" value={f.paramGroup} onChange={(e) => set({ paramGroup: e.target.value })}>
              <option value="">default{family ? `.${family}` : ''}</option>
              {groups.params.filter((p) => !family || p.DBParameterGroupFamily === family).map((p) => <option key={p.DBParameterGroupName} value={p.DBParameterGroupName}>{p.DBParameterGroupName}</option>)}
            </Select>
          </label>
        </div>
      </Container>
      {err && <Alert type="error">{err}</Alert>}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button className="btn link" onClick={() => nav('/rds/databases')}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={create}>{busy ? 'Creating…' : 'Create database'}</button>
      </div>
    </div>
  );
}

/* ---------------- Snapshots ---------------- */

export function Snapshots() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Snapshots"
      load={async () => ((await rds('DescribeDBSnapshots')).DBSnapshots || []).filter(isRds)}
      rowKey={(s) => s.DBSnapshotIdentifier}
      poll={5000}
      gone={(s) => s.Status === 'deleting'}
      cols={[
        { h: 'Snapshot name', r: (s) => <Copy text={s.DBSnapshotIdentifier} />, s: (s) => s.DBSnapshotIdentifier },
        { h: 'DB instance', r: (s) => s.DBInstanceIdentifier },
        { h: 'Status', r: (s) => <Status s={s.Status} /> },
        { h: 'Engine', r: (s) => `${engineLabel(s.Engine)} ${s.EngineVersion || ''}` },
        { h: 'Type', r: (s) => s.SnapshotType || 'manual' },
        { h: 'Storage', r: (s) => `${s.AllocatedStorage} GiB` },
        { h: 'Created', r: (s) => ago(s.SnapshotCreateTime) },
      ]}
      create={{
        label: 'Take snapshot',
        run: (reload) => ui.form({
          title: 'Take snapshot',
          fields: [
            { k: 'db', label: 'DB instance', type: 'select', required: true, options: async () => (await rdsInstances()).filter((d: any) => d.DBInstanceStatus === 'available').map((d: any) => ({ value: d.DBInstanceIdentifier, label: `${d.DBInstanceIdentifier} · ${engineLabel(d.Engine)}` })) },
            { k: 'id', label: 'Snapshot name', required: true },
          ],
          run: (x) => (validId(x.id), rds('CreateDBSnapshot', { DBInstanceIdentifier: x.db, DBSnapshotIdentifier: x.id })),
        }).then((ok) => ok && reload()),
      }}
      actions={[
        {
          label: 'Restore snapshot',
          enabled: (s) => s.length === 1 && s[0].Status === 'available',
          run: ([s]) => ui.form({
            title: `Restore snapshot · ${s.DBSnapshotIdentifier}`,
            submit: 'Restore DB instance',
            intro: <p className="muted">Creates a new database from this snapshot. The original database is not changed.</p>,
            fields: [
              { k: 'id', label: 'New DB instance identifier', required: true, def: `${s.DBInstanceIdentifier}-restored` },
              { k: 'cls', label: 'DB instance class', type: 'select', def: 'db.t3.micro', options: DB_CLASSES.map((x) => ({ value: x, label: x })) },
            ],
            run: (x) => (validId(x.id), rds('RestoreDBInstanceFromDBSnapshot', { DBSnapshotIdentifier: s.DBSnapshotIdentifier, DBInstanceIdentifier: x.id, DBInstanceClass: x.cls })),
          }).then((ok) => ok && 'Restore started. Find the new database under Databases.'),
        },
        deleteAction(ui, 'Delete snapshot', (s: any) => s.DBSnapshotIdentifier, (s) => rds('DeleteDBSnapshot', { DBSnapshotIdentifier: s.DBSnapshotIdentifier })),
      ]}
      detail={(s) => <KV cols={4} items={[
        ['Snapshot name', s.DBSnapshotIdentifier], ['DB instance', s.DBInstanceIdentifier], ['Status', <Status s={s.Status} />], ['Engine', `${engineLabel(s.Engine)} ${s.EngineVersion || ''}`],
        ['Master username', s.MasterUsername], ['Storage', `${s.AllocatedStorage} GiB`], ['Port', s.Port], ['Created', s.SnapshotCreateTime ? new Date(s.SnapshotCreateTime).toLocaleString() : '-'],
      ]} />}
    />
  );
}

/* ---------------- Subnet groups ---------------- */

export function SubnetGroups() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Subnet groups"
      desc="Subnet groups name the VPC subnets a database can be placed in."
      load={async () => (await rds('DescribeDBSubnetGroups')).DBSubnetGroups || []}
      rowKey={(g) => g.DBSubnetGroupName}
      cols={[
        { h: 'Name', r: (g) => g.DBSubnetGroupName, s: (g) => g.DBSubnetGroupName },
        { h: 'Description', r: (g) => g.DBSubnetGroupDescription || '-' },
        { h: 'Status', r: (g) => <Status s={(g.SubnetGroupStatus || 'complete').toLowerCase() === 'complete' ? 'available' : g.SubnetGroupStatus} /> },
        { h: 'VPC', r: (g) => g.VpcId || '-' },
        { h: 'Subnets', r: (g) => (g.Subnets || []).length },
      ]}
      create={{
        label: 'Create DB subnet group',
        run: (reload) => ui.form({
          title: 'Create DB subnet group',
          fields: [
            { k: 'name', label: 'Name', required: true },
            { k: 'desc', label: 'Description', required: true, def: 'Lab database subnets' },
            {
              k: 'subnets', label: 'Subnets', type: 'multiselect', required: true, help: 'Pick subnets from one VPC, in at least two Availability Zones.',
              options: async () => ((await ec2('DescribeSubnets')).Subnets || []).map((s: any) => ({ value: s.SubnetId, label: `${s.SubnetId} · ${s.CidrBlock} · ${s.AvailabilityZone} · ${s.VpcId}` })),
            },
          ],
          run: (x) => rds('CreateDBSubnetGroup', { DBSubnetGroupName: x.name, DBSubnetGroupDescription: x.desc, SubnetIds: x.subnets }),
        }).then((ok) => ok && reload()),
      }}
      actions={[deleteAction(ui, 'Delete', (g: any) => g.DBSubnetGroupName, (g) => rds('DeleteDBSubnetGroup', { DBSubnetGroupName: g.DBSubnetGroupName }))]}
      detail={(g) => (
        <SimpleTable rows={g.Subnets || []} cols={[
          ['Subnet ID', (s: any) => s.SubnetIdentifier],
          ['Availability Zone', (s: any) => s.SubnetAvailabilityZone?.Name || '-'],
          ['Status', (s: any) => <Status s={(s.SubnetStatus || 'Active').toLowerCase()} />],
        ]} empty="No subnets" />
      )}
    />
  );
}

/* ---------------- Parameter groups ---------------- */

function Parameters({ name }: { name: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  useEffect(() => void rds('DescribeDBParameters', { DBParameterGroupName: name }).then((r) => setRows(r.Parameters || [])).catch(() => setRows([])), [name]);
  if (!rows) return <p className="muted">Loading parameters…</p>;
  return (
    <SimpleTable rows={rows.slice(0, 200)} cols={[
      ['Name', (p: any) => <code>{p.ParameterName}</code>],
      ['Value', (p: any) => p.ParameterValue ?? <span className="muted">engine default</span>],
      ['Source', (p: any) => p.Source || '-'],
      ['Apply type', (p: any) => p.ApplyType || '-'],
    ]} empty="This group has no parameters set." />
  );
}

export function ParameterGroups() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Parameter groups"
      load={async () => (await rds('DescribeDBParameterGroups')).DBParameterGroups || []}
      rowKey={(g) => g.DBParameterGroupName}
      cols={[
        { h: 'Name', r: (g) => g.DBParameterGroupName, s: (g) => g.DBParameterGroupName },
        { h: 'Family', r: (g) => g.DBParameterGroupFamily },
        { h: 'Type', r: (g) => (g.DBParameterGroupName.startsWith('default.') ? 'Default' : 'Custom') },
        { h: 'Description', r: (g) => g.Description || '-' },
      ]}
      create={{
        label: 'Create parameter group',
        run: (reload) => ui.form({
          title: 'Create parameter group',
          fields: [
            {
              k: 'family', label: 'Parameter group family', type: 'select', required: true,
              options: async () => {
                const all = await Promise.all(ENGINES.map((e) => rds('DescribeDBEngineVersions', { Engine: e.id }).then((r) => r.DBEngineVersions || []).catch(() => [])));
                return [...new Set(all.flat().map((v: any) => v.DBParameterGroupFamily).filter(Boolean))].map((x) => ({ value: x as string, label: x as string }));
              },
            },
            { k: 'name', label: 'Group name', required: true },
            { k: 'desc', label: 'Description', required: true, def: 'Lab parameter group' },
          ],
          run: (x) => rds('CreateDBParameterGroup', { DBParameterGroupName: x.name, DBParameterGroupFamily: x.family, Description: x.desc }),
        }).then((ok) => ok && reload()),
      }}
      actions={[deleteAction(ui, 'Delete', (g: any) => g.DBParameterGroupName, (g) => rds('DeleteDBParameterGroup', { DBParameterGroupName: g.DBParameterGroupName }))]}
      detail={(g) => <Parameters name={g.DBParameterGroupName} />}
    />
  );
}
