import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { elb, getJson, instancesFlat, nameOf } from '../api';
import { ago, deleteAction } from '../common';
import { instanceOptions, sgOptions, subnetOptions, vpcOptions } from '../options';
import { Container, Copy, Field, KV, Modal, MultiSelect, ResourcePage, RLink, SimpleTable, Status, Tabs, useUI, Alert, Select } from '../ui';

const shortArn = (arn?: string) => arn?.split('/').slice(1, 2).join('') || arn;
const tgName = (arn?: string) => arn?.split(':targetgroup/')[1]?.split('/')[0] || arn;

export function describeAction(a: any) {
  if (!a) return '-';
  if (a.Type === 'forward') {
    const tgs = a.ForwardConfig?.TargetGroups?.map((t: any) => t.TargetGroupArn) || [a.TargetGroupArn];
    return `Forward to ${tgs.map(tgName).join(', ')}`;
  }
  if (a.Type === 'fixed-response') return `Return fixed response ${a.FixedResponseConfig?.StatusCode}`;
  if (a.Type === 'redirect') return `Redirect to ${a.RedirectConfig?.Protocol || '#{protocol}'}://${a.RedirectConfig?.Host || '#{host}'}:${a.RedirectConfig?.Port || '#{port}'}${a.RedirectConfig?.Path || '/#{path}'} (${a.RedirectConfig?.StatusCode})`;
  return a.Type;
}

const describeCond = (c: any) => {
  const vals = c.PathPatternConfig?.Values || c.HostHeaderConfig?.Values || c.HttpRequestMethodConfig?.Values || c.SourceIpConfig?.Values || c.HttpHeaderConfig?.Values || c.Values || [];
  const label = ({ 'path-pattern': 'Path', 'host-header': 'Host', 'http-request-method': 'Method', 'source-ip': 'Source IP', 'http-header': `Header ${c.HttpHeaderConfig?.HttpHeaderName}` } as any)[c.Field] || c.Field;
  return `${label} is ${vals.join(' OR ')}`;
};

const tgOptions = (vpcId?: string) => async () =>
  ((await elb('DescribeTargetGroups')).TargetGroups || []).filter((t: any) => !vpcId || t.VpcId === vpcId).map((t: any) => ({ value: t.TargetGroupArn, label: `${t.TargetGroupName} (${t.Protocol}:${t.Port})` }));

export function actionFields(isAlb: boolean, vpcId?: string): Field[] {
  return [
    { k: 'atype', label: 'Action', type: 'select', def: 'forward', options: isAlb
      ? [{ value: 'forward', label: 'Forward to target group' }, { value: 'fixed-response', label: 'Return fixed response' }, { value: 'redirect', label: 'Redirect to URL' }]
      : [{ value: 'forward', label: 'Forward to target group' }] },
    { k: 'tg', label: 'Target group', type: 'select', options: tgOptions(vpcId), show: (v) => v.atype === 'forward' },
    { k: 'code', label: 'Response code', def: '200', show: (v) => v.atype === 'fixed-response' },
    { k: 'ctype', label: 'Content type', type: 'select', def: 'text/plain', options: ['text/plain', 'text/html', 'application/json'].map((x) => ({ value: x, label: x })), show: (v) => v.atype === 'fixed-response' },
    { k: 'body', label: 'Response body', type: 'textarea', show: (v) => v.atype === 'fixed-response' },
    { k: 'rhost', label: 'Redirect host', def: '#{host}', show: (v) => v.atype === 'redirect' },
    { k: 'rport', label: 'Redirect port', def: '#{port}', show: (v) => v.atype === 'redirect' },
    { k: 'rpath', label: 'Redirect path', def: '/#{path}', show: (v) => v.atype === 'redirect' },
    { k: 'rcode', label: 'Status code', type: 'select', def: 'HTTP_301', options: [{ value: 'HTTP_301', label: '301 - Permanently moved' }, { value: 'HTTP_302', label: '302 - Found' }], show: (v) => v.atype === 'redirect' },
  ];
}

export function buildAction(v: Record<string, any>) {
  if (v.atype === 'fixed-response') return { Type: 'fixed-response', FixedResponseConfig: { StatusCode: v.code, ContentType: v.ctype, MessageBody: v.body } };
  if (v.atype === 'redirect') return { Type: 'redirect', RedirectConfig: { Protocol: '#{protocol}', Host: v.rhost, Port: v.rport, Path: v.rpath, Query: '#{query}', StatusCode: v.rcode } };
  if (!v.tg) throw new Error('Choose a target group.');
  return { Type: 'forward', TargetGroupArn: v.tg };
}

/* ---------------- Load balancers ---------------- */

export function LoadBalancers() {
  const ui = useUI();
  const nav = useNavigate();
  return (
    <ResourcePage<any>
      title="Load balancers"
      desc="Each load balancer runs as a real HAProxy node inside its VPC. Use the local endpoint to send traffic."
      poll={5000}
      load={async () => {
        const [r, plane] = await Promise.all([elb('DescribeLoadBalancers'), getJson('/api/lb-plane')]);
        return (r.LoadBalancers || []).map((l: any) => ({ ...l, _plane: plane.loadBalancers[l.LoadBalancerArn] }));
      }}
      rowKey={(l) => l.LoadBalancerArn}
      cols={[
        { h: 'Name', r: (l) => l.LoadBalancerName },
        { h: 'DNS name', r: (l) => <Copy text={l.DNSName} /> },
        { h: 'Local endpoint', r: (l) => (l._plane?.endpoints || []).map((e: any) => <div key={e.port}>{e.protocol === 'TCP' || e.protocol === 'TLS' ? <code>{e.url}</code> : <a href={e.url} target="_blank" rel="noreferrer" onClick={(ev) => ev.stopPropagation()}>{e.url}</a>} <span className="muted">· listener {e.port}</span></div>) },
        { h: 'State', r: (l) => <Status s={l.State?.Code} /> },
        { h: 'Data plane', r: (l) => <Status s={l._plane?.state || 'provisioning'} /> },
        { h: 'VPC ID', r: (l) => l.VpcId },
        { h: 'Availability Zones', r: (l) => `${(l.AvailabilityZones || []).length} Availability Zones` },
        { h: 'Type', r: (l) => l.Type },
        { h: 'Date created', r: (l) => ago(l.CreatedTime) },
      ]}
      create={{ label: 'Create load balancer', run: () => nav('/ec2/create-lb') }}
      actions={[
        {
          label: 'Edit security groups',
          enabled: (s) => s.length === 1 && s[0].Type === 'application',
          run: ([l]) => ui.form({
            title: `Edit security groups · ${l.LoadBalancerName}`,
            submit: 'Save',
            fields: [{ k: 'sgs', label: 'Security groups', type: 'multiselect', required: true, def: l.SecurityGroups || [], options: sgOptions(l.VpcId) }],
            run: (v) => elb('SetSecurityGroups', { LoadBalancerArn: l.LoadBalancerArn, SecurityGroups: v.sgs }),
          }).then((ok) => ok && 'Security groups updated'),
        },
        {
          label: 'Edit subnets',
          enabled: (s) => s.length === 1,
          run: ([l]) => ui.form({
            title: `Edit subnets · ${l.LoadBalancerName}`,
            submit: 'Save',
            fields: [{ k: 'subnets', label: 'Subnets', type: 'multiselect', required: true, def: (l.AvailabilityZones || []).map((z: any) => z.SubnetId), options: subnetOptions(l.VpcId) }],
            run: (v) => elb('SetSubnets', { LoadBalancerArn: l.LoadBalancerArn, Subnets: v.subnets }),
          }).then((ok) => ok && 'Subnets updated'),
        },
        deleteAction(ui, 'Delete load balancer', (l: any) => l.LoadBalancerName, (l) => elb('DeleteLoadBalancer', { LoadBalancerArn: l.LoadBalancerArn })),
      ]}
      detailTitle={(l) => l.LoadBalancerName}
      detail={(l) => (
        <Tabs tabs={[
          ['Details', (
            <div key="d">
              <KV cols={3} items={[
                ['Load balancer type', l.Type === 'application' ? 'Application' : l.Type === 'network' ? 'Network' : l.Type], ['Status', <Status s={l.State?.Code} />], ['VPC', <RLink to={`/vpc/vpcs?q=${l.VpcId}`}>{l.VpcId}</RLink>],
                ['Scheme', l.Scheme], ['IP address type', l.IpAddressType], ['Hosted zone', l.CanonicalHostedZoneId],
                ['DNS name', <Copy text={l.DNSName} />], ['Load balancer ARN', <Copy text={l.LoadBalancerArn} />], ['Date created', new Date(l.CreatedTime).toLocaleString()],
              ]} />
              <h3 style={{ margin: '18px 0 8px' }}>Lab data plane</h3>
              <KV cols={3} items={[
                ['State', <Status s={l._plane?.state || 'provisioning'} />],
                ['Container', <code>{l._plane?.container}</code>],
                ['HAProxy stats', l._plane?.statsUrl ? <a href={l._plane.statsUrl} target="_blank" rel="noreferrer">{l._plane.statsUrl}</a> : '-'],
              ]} />
              {l._plane?.message && <Alert type="warn">{l._plane.message}</Alert>}
            </div>
          )],
          ['Listeners and rules', <Listeners key={l.LoadBalancerArn} lb={l} />],
          ['Network mapping', <SimpleTable key="n" rows={l.AvailabilityZones || []} cols={[['Zone', (z: any) => z.ZoneName], ['Subnet', (z: any) => <RLink to={`/vpc/subnets?q=${z.SubnetId}`}>{z.SubnetId}</RLink>], ['Addresses', (z: any) => (z.LoadBalancerAddresses || []).map((a: any) => a.IpAddress || a.PrivateIPv4Address).join(', ') || 'Assigned by AWS']]} />],
          ['Security', <SimpleTable key="s" rows={l.SecurityGroups || []} cols={[['Security group', (g: string) => <RLink to={`/ec2/security-groups?q=${g}`}>{g}</RLink>]]} empty={l.Type === 'network' ? 'No security groups' : 'None'} />],
        ]} />
      )}
    />
  );
}

function Listeners({ lb }: { lb: any }) {
  const ui = useUI();
  const isAlb = lb.Type === 'application';
  const [ls, setLs] = useState<any[] | null>(null);
  const load = useCallback(() => elb('DescribeListeners', { LoadBalancerArn: lb.LoadBalancerArn }).then((r) => setLs(r.Listeners || [])), [lb.LoadBalancerArn]);
  useEffect(() => void load(), [load]);
  const add = () =>
    ui.form({
      title: 'Add listener',
      submit: 'Add',
      fields: [
        { k: 'proto', label: 'Protocol', type: 'select', def: isAlb ? 'HTTP' : 'TCP', options: (isAlb ? ['HTTP', 'HTTPS'] : ['TCP', 'TLS', 'UDP', 'TCP_UDP']).map((x) => ({ value: x, label: x })) },
        { k: 'port', label: 'Port', type: 'number', def: isAlb ? '80' : '80', required: true },
        ...actionFields(isAlb, lb.VpcId),
      ],
      run: (v) => elb('CreateListener', { LoadBalancerArn: lb.LoadBalancerArn, Protocol: v.proto, Port: Number(v.port), DefaultActions: [buildAction(v)] }),
    }).then((ok) => ok && load());
  const editDefault = (l: any) =>
    ui.form({
      title: `Edit listener ${l.Protocol}:${l.Port}`,
      submit: 'Save',
      fields: [{ k: 'port', label: 'Port', type: 'number', def: String(l.Port) }, ...actionFields(isAlb, lb.VpcId)],
      run: (v) => elb('ModifyListener', { ListenerArn: l.ListenerArn, Port: Number(v.port), DefaultActions: [buildAction(v)] }),
    }).then((ok) => ok && load());
  const del = async (l: any) => {
    if (!(await ui.confirm('Delete listener', <p>Delete listener {l.Protocol}:{l.Port}?</p>))) return;
    await elb('DeleteListener', { ListenerArn: l.ListenerArn }).catch((e) => ui.flash('error', e.message));
    load();
  };
  return (
    <Container title={`Listeners (${ls?.length ?? '…'})`} desc="A listener checks for connection requests on its port and routes them by its rules." actions={<button className="btn" onClick={add}>Add listener</button>}>
      <SimpleTable rows={ls || []} cols={[
        ['Protocol:Port', (l: any) => <b>{l.Protocol}:{l.Port}</b>],
        ['Default action', (l: any) => describeAction(l.DefaultActions?.[0])],
        ['ARN', (l: any) => <Copy text={shortArn(l.ListenerArn.split(':listener/')[1])} />],
        ['', (l: any) => (
          <div className="row">
            <button className="btn sm" onClick={() => editDefault(l)}>Edit</button>
            {isAlb && <button className="btn sm" onClick={() => ui.modal((close) => <Rules listener={l} lb={lb} close={close} />)}>Manage rules</button>}
            <button className="btn sm" onClick={() => del(l)}>Delete</button>
          </div>
        )],
      ]} empty="No listeners. Add one to start accepting traffic." />
    </Container>
  );
}

function Rules({ listener, lb, close }: { listener: any; lb: any; close: () => void }) {
  const ui = useUI();
  const [rules, setRules] = useState<any[]>([]);
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState('');
  const [v, setV] = useState<Record<string, any>>({ priority: '', field: 'path-pattern', values: '/api/*', atype: 'forward', tg: '', code: '200', ctype: 'text/plain', body: '', rhost: '#{host}', rport: '#{port}', rpath: '/#{path}', rcode: 'HTTP_301' });
  const [tgs, setTgs] = useState<any[]>([]);
  const load = useCallback(() => elb('DescribeRules', { ListenerArn: listener.ListenerArn }).then((r) => setRules((r.Rules || []).sort((a: any, b: any) => (a.IsDefault ? 1 : b.IsDefault ? -1 : Number(a.Priority) - Number(b.Priority))))), [listener.ListenerArn]);
  useEffect(() => {
    load();
    tgOptions(lb.VpcId)().then(setTgs);
  }, [load, lb.VpcId]);
  const save = async () => {
    setErr('');
    try {
      const vals = String(v.values).split(',').map((s) => s.trim()).filter(Boolean);
      const cond: any = { Field: v.field };
      if (v.field === 'path-pattern') cond.PathPatternConfig = { Values: vals };
      else if (v.field === 'host-header') cond.HostHeaderConfig = { Values: vals };
      else if (v.field === 'http-request-method') cond.HttpRequestMethodConfig = { Values: vals.map((x) => x.toUpperCase()) };
      else if (v.field === 'source-ip') cond.SourceIpConfig = { Values: vals };
      const used = rules.filter((r) => !r.IsDefault).map((r) => Number(r.Priority));
      await elb('CreateRule', { ListenerArn: listener.ListenerArn, Priority: Number(v.priority) || Math.max(0, ...used) + 10, Conditions: [cond], Actions: [buildAction(v)] });
      setAdding(false);
      load();
    } catch (e: any) {
      setErr(e.message);
    }
  };
  const set = (k: string, x: any) => setV((o) => ({ ...o, [k]: x }));
  return (
    <Modal wide title={`Rules · ${listener.Protocol}:${listener.Port}`} onClose={close} footer={<button className="btn" onClick={close}>Close</button>}>
      <p className="muted">Rules are evaluated in priority order (lowest first). The default rule applies when nothing else matches.</p>
      <SimpleTable rows={rules} cols={[
        ['Priority', (r: any) => (r.IsDefault ? 'Default' : r.Priority)],
        ['Conditions (If)', (r: any) => (r.IsDefault ? 'If no other rule applies' : (r.Conditions || []).map(describeCond).join(' AND '))],
        ['Actions (Then)', (r: any) => describeAction(r.Actions?.[0])],
        ['', (r: any) => !r.IsDefault && <button className="btn sm" onClick={async () => { await elb('DeleteRule', { RuleArn: r.RuleArn }).catch((e) => ui.flash('error', e.message)); load(); }}>Delete</button>],
      ]} />
      {!adding ? <button className="btn" style={{ marginTop: 12 }} onClick={() => setAdding(true)}>Add rule</button> : (
        <Container title="New rule">
          <div className="grid3">
            <label className="field"><span>Priority</span><input value={v.priority} placeholder="auto" onChange={(e) => set('priority', e.target.value)} /></label>
            <label className="field"><span>Condition</span>
              <Select value={v.field} onChange={(e) => set('field', e.target.value)}>
                <option value="path-pattern">Path</option><option value="host-header">Host header</option><option value="http-request-method">HTTP request method</option><option value="source-ip">Source IP</option>
              </Select>
            </label>
            <label className="field"><span>Values (comma separated)</span><input value={v.values} onChange={(e) => set('values', e.target.value)} /></label>
          </div>
          <div className="grid3">
            <label className="field"><span>Action</span>
              <Select value={v.atype} onChange={(e) => set('atype', e.target.value)}>
                <option value="forward">Forward to target group</option><option value="fixed-response">Return fixed response</option><option value="redirect">Redirect</option>
              </Select>
            </label>
            {v.atype === 'forward' && <label className="field"><span>Target group</span><Select value={v.tg} onChange={(e) => set('tg', e.target.value)}><option value="">Choose…</option>{tgs.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</Select></label>}
            {v.atype === 'fixed-response' && <>
              <label className="field"><span>Status code</span><input value={v.code} onChange={(e) => set('code', e.target.value)} /></label>
              <label className="field"><span>Body</span><input value={v.body} onChange={(e) => set('body', e.target.value)} /></label>
            </>}
            {v.atype === 'redirect' && <>
              <label className="field"><span>Host</span><input value={v.rhost} onChange={(e) => set('rhost', e.target.value)} /></label>
              <label className="field"><span>Path</span><input value={v.rpath} onChange={(e) => set('rpath', e.target.value)} /></label>
            </>}
          </div>
          {err && <Alert type="error">{err}</Alert>}
          <div className="row"><button className="btn link" onClick={() => setAdding(false)}>Cancel</button><button className="btn primary" onClick={save}>Save rule</button></div>
        </Container>
      )}
    </Modal>
  );
}

/* ---------------- Target groups ---------------- */

export const tgFields = (): Field[] => [
  { k: 'ttype', label: 'Target type', type: 'select', def: 'instance', options: [{ value: 'instance', label: 'Instances' }, { value: 'ip', label: 'IP addresses' }] },
  { k: 'name', label: 'Target group name', required: true, placeholder: 'web-tg', help: 'Up to 32 alphanumeric characters or hyphens.' },
  { k: 'proto', label: 'Protocol', type: 'select', def: 'HTTP', options: ['HTTP', 'HTTPS', 'TCP', 'TLS', 'UDP', 'TCP_UDP'].map((x) => ({ value: x, label: x })) },
  { k: 'port', label: 'Port', type: 'number', def: '80', required: true },
  { k: 'vpc', label: 'VPC', type: 'select', options: vpcOptions, required: true },
  { k: 'hcproto', label: 'Health check protocol', type: 'select', def: 'HTTP', options: ['HTTP', 'HTTPS', 'TCP'].map((x) => ({ value: x, label: x })) },
  { k: 'hcpath', label: 'Health check path', def: '/', show: (v) => v.hcproto !== 'TCP' },
  { k: 'interval', label: 'Health check interval (seconds)', type: 'number', def: '10' },
  { k: 'healthy', label: 'Healthy threshold', type: 'number', def: '2' },
  { k: 'unhealthy', label: 'Unhealthy threshold', type: 'number', def: '2' },
  { k: 'matcher', label: 'Success codes', def: '200', show: (v) => v.hcproto !== 'TCP' },
];

export function createTgInput(v: Record<string, any>) {
  const http = v.hcproto !== 'TCP';
  return {
    Name: v.name, TargetType: v.ttype, Protocol: v.proto, Port: Number(v.port), VpcId: v.vpc,
    HealthCheckProtocol: v.hcproto, HealthCheckPath: http ? v.hcpath || '/' : undefined,
    HealthCheckIntervalSeconds: Number(v.interval) || 10, HealthyThresholdCount: Number(v.healthy) || 2, UnhealthyThresholdCount: Number(v.unhealthy) || 2,
    Matcher: http ? { HttpCode: v.matcher || '200' } : undefined,
  };
}

export function TargetGroups() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Target groups"
      poll={5000}
      load={async () => (await elb('DescribeTargetGroups')).TargetGroups || []}
      rowKey={(t) => t.TargetGroupArn}
      cols={[
        { h: 'Name', r: (t) => t.TargetGroupName },
        { h: 'Port', r: (t) => t.Port },
        { h: 'Protocol', r: (t) => t.Protocol },
        { h: 'Target type', r: (t) => t.TargetType },
        { h: 'Load balancer', r: (t) => (t.LoadBalancerArns || []).map((a: string) => a.split('/')[2]).join(', ') || 'None associated' },
        { h: 'VPC ID', r: (t) => t.VpcId },
        { h: 'Health check', r: (t) => `${t.HealthCheckProtocol} ${t.HealthCheckPath || ''}` },
      ]}
      create={{
        label: 'Create target group',
        run: (reload) => ui.form({ title: 'Create target group', fields: tgFields(), run: (v) => elb('CreateTargetGroup', createTgInput(v)) }).then((ok) => ok && reload()),
      }}
      actions={[
        {
          label: 'Edit health check settings',
          enabled: (s) => s.length === 1,
          run: ([t]) => ui.form({
            title: `Health checks · ${t.TargetGroupName}`,
            submit: 'Save changes',
            fields: [
              { k: 'hcproto', label: 'Protocol', type: 'select', def: t.HealthCheckProtocol, options: ['HTTP', 'HTTPS', 'TCP'].map((x) => ({ value: x, label: x })) },
              { k: 'hcpath', label: 'Path', def: t.HealthCheckPath || '/', show: (v) => v.hcproto !== 'TCP' },
              { k: 'hcport', label: 'Port', def: t.HealthCheckPort || 'traffic-port' },
              { k: 'interval', label: 'Interval (s)', type: 'number', def: String(t.HealthCheckIntervalSeconds) },
              { k: 'healthy', label: 'Healthy threshold', type: 'number', def: String(t.HealthyThresholdCount) },
              { k: 'unhealthy', label: 'Unhealthy threshold', type: 'number', def: String(t.UnhealthyThresholdCount) },
              { k: 'matcher', label: 'Success codes', def: t.Matcher?.HttpCode || '200', show: (v) => v.hcproto !== 'TCP' },
            ],
            run: (v) => elb('ModifyTargetGroup', {
              TargetGroupArn: t.TargetGroupArn, HealthCheckProtocol: v.hcproto, HealthCheckPath: v.hcproto !== 'TCP' ? v.hcpath : undefined, HealthCheckPort: v.hcport,
              HealthCheckIntervalSeconds: Number(v.interval), HealthyThresholdCount: Number(v.healthy), UnhealthyThresholdCount: Number(v.unhealthy),
              Matcher: v.hcproto !== 'TCP' ? { HttpCode: v.matcher } : undefined,
            }),
          }).then((ok) => ok && 'Health check settings saved'),
        },
        deleteAction(ui, 'Delete target group', (t: any) => t.TargetGroupName, (t) => elb('DeleteTargetGroup', { TargetGroupArn: t.TargetGroupArn })),
      ]}
      detailTitle={(t) => t.TargetGroupName}
      detail={(t) => (
        <Tabs tabs={[
          ['Targets', <Targets key={t.TargetGroupArn} tg={t} />],
          ['Health checks', <KV key="h" cols={4} items={[['Protocol', t.HealthCheckProtocol], ['Path', t.HealthCheckPath], ['Port', t.HealthCheckPort], ['Interval', `${t.HealthCheckIntervalSeconds} seconds`], ['Timeout', `${t.HealthCheckTimeoutSeconds} seconds`], ['Healthy threshold', t.HealthyThresholdCount], ['Unhealthy threshold', t.UnhealthyThresholdCount], ['Success codes', t.Matcher?.HttpCode]]} />],
          ['Details', <KV key="d" cols={3} items={[['ARN', <Copy text={t.TargetGroupArn} />], ['Target type', t.TargetType], ['Protocol : Port', `${t.Protocol}: ${t.Port}`], ['VPC', t.VpcId], ['IP address type', t.IpAddressType], ['Load balancers', (t.LoadBalancerArns || []).map((a: string) => a.split('/')[2]).join(', ') || 'None']]} />],
        ]} />
      )}
    />
  );
}

function Targets({ tg }: { tg: any }) {
  const ui = useUI();
  const [rows, setRows] = useState<any[] | null>(null);
  const load = useCallback(async () => {
    const [h, plane, insts] = await Promise.all([elb('DescribeTargetHealth', { TargetGroupArn: tg.TargetGroupArn }), getJson('/api/lb-plane'), instancesFlat()]);
    const live = plane.targetHealth[tg.TargetGroupArn] || {};
    const unused = !(tg.LoadBalancerArns || []).length;
    setRows((h.TargetHealthDescriptions || []).map((d: any) => {
      const key = `${d.Target.Id}:${d.Target.Port}`;
      const inst = insts.find((i: any) => i.InstanceId === d.Target.Id);
      let health = live[key];
      if (unused) health = { state: 'unused', reason: 'Target.NotInUse', description: 'Target group is not configured to receive traffic from the load balancer' };
      else if (inst && inst.State?.Name !== 'running') health = { state: 'unused', reason: 'Target.InvalidState', description: `Target is in the ${inst.State?.Name} state` };
      else if (!health) health = { state: 'initial', reason: 'Elb.RegistrationInProgress', description: 'Target registration is in progress' };
      return { ...d.Target, name: nameOf(inst), az: inst?.Placement?.AvailabilityZone || d.Target.AvailabilityZone, health };
    }));
  }, [tg.TargetGroupArn, tg.LoadBalancerArns]);
  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [load]);
  const register = () =>
    ui.modal((close) => <RegisterTargets tg={tg} close={(c) => (close(), c && load())} />);
  return (
    <Container title={`Registered targets (${rows?.length ?? '…'})`} desc="Health is measured by real health checks from the load balancer's HAProxy node." actions={<button className="btn" onClick={register}>Register targets</button>}>
      <SimpleTable rows={rows || []} cols={[
        [tg.TargetType === 'ip' ? 'IP address' : 'Instance ID', (r: any) => r.Id],
        ['Name', (r: any) => r.name || '-'],
        ['Port', (r: any) => r.Port],
        ['Zone', (r: any) => r.az || '-'],
        ['Health status', (r: any) => <Status s={r.health.state} />],
        ['Health status details', (r: any) => <span className="muted">{r.health.description || r.health.reason || ''}</span>],
        ['', (r: any) => <button className="btn sm" onClick={async () => { await elb('DeregisterTargets', { TargetGroupArn: tg.TargetGroupArn, Targets: [{ Id: r.Id, Port: r.Port }] }); load(); }}>Deregister</button>],
      ]} empty="No targets registered" />
    </Container>
  );
}

function RegisterTargets({ tg, close }: { tg: any; close: (c: boolean) => void }) {
  const [opts, setOpts] = useState<any[]>([]);
  const [sel, setSel] = useState<string[]>([]);
  const [ips, setIps] = useState('');
  const [port, setPort] = useState(String(tg.Port));
  const [err, setErr] = useState('');
  useEffect(() => void instanceOptions(['running', 'stopped'])().then((o) => setOpts(o)), []);
  const save = async () => {
    try {
      const ids = tg.TargetType === 'ip' ? ips.split(/[\s,]+/).filter(Boolean) : sel;
      if (!ids.length) throw new Error('Select at least one target.');
      await elb('RegisterTargets', { TargetGroupArn: tg.TargetGroupArn, Targets: ids.map((Id) => ({ Id, Port: Number(port) })) });
      close(true);
    } catch (e: any) {
      setErr(e.message);
    }
  };
  return (
    <Modal title={`Register targets · ${tg.TargetGroupName}`} onClose={() => close(false)} footer={<><button className="btn link" onClick={() => close(false)}>Cancel</button><button className="btn primary" onClick={save}>Register pending targets</button></>}>
      {tg.TargetType === 'ip' ? (
        <label className="field"><span>IPv4 addresses</span><small>Space or comma separated, from within the VPC.</small><input value={ips} onChange={(e) => setIps(e.target.value)} /></label>
      ) : (
        <div className="field"><span>Available instances</span><MultiSelect options={opts} value={sel} onChange={setSel} /></div>
      )}
      <label className="field"><span>Ports for the selected targets</span><input type="number" value={port} onChange={(e) => setPort(e.target.value)} /></label>
      {err && <Alert type="error">{err}</Alert>}
    </Modal>
  );
}
