import React, { useEffect, useState } from 'react';
import { ec2, nameOf } from '../api';
import { ControlPlaneNote, deleteAction, portText, presetFor, renameAction, RULE_PRESETS } from '../common';
import { subnetOptions, vpcOptions } from '../options';
import { Container, Copy, KV, Modal, ResourcePage, RLink, SimpleTable, Status, Tabs, tagsTable, useUI, Alert, Select } from '../ui';

const protoName = (p: string) => ({ '-1': 'All', tcp: 'TCP', udp: 'UDP', icmp: 'ICMP', '6': 'TCP', '17': 'UDP', '1': 'ICMP' } as any)[p] || p;

/* ---------------- Security groups ---------------- */

type SgRow = { preset: string; proto: string; from: string; to: string; src: string; desc: string; orig?: any };

const ruleSource = (r: any) => r.CidrIpv4 || r.CidrIpv6 || r.ReferencedGroupInfo?.GroupId || r.PrefixListId || '';

function toRow(r: any): SgRow {
  const proto = r.IpProtocol;
  return { preset: presetFor(proto, r.FromPort, r.ToPort), proto, from: String(r.FromPort ?? ''), to: String(r.ToPort ?? ''), src: ruleSource(r), desc: r.Description || '', orig: r };
}

function permission(r: SgRow) {
  const p: any = { IpProtocol: r.proto };
  if (r.proto !== '-1') {
    p.FromPort = Number(r.from);
    p.ToPort = Number(r.to || r.from);
  }
  const d = r.desc || undefined;
  if (r.src.startsWith('sg-')) p.UserIdGroupPairs = [{ GroupId: r.src, Description: d }];
  else if (r.src.startsWith('pl-')) p.PrefixListIds = [{ PrefixListId: r.src, Description: d }];
  else if (r.src.includes(':')) p.Ipv6Ranges = [{ CidrIpv6: r.src, Description: d }];
  else p.IpRanges = [{ CidrIp: r.src, Description: d }];
  return p;
}

const same = (r: SgRow) => {
  const o = toRow(r.orig);
  return o.proto === r.proto && o.from === r.from && o.to === r.to && o.src === r.src && o.desc === r.desc;
};

function EditSgRules({ sg, egress, close }: { sg: any; egress: boolean; close: (changed: boolean) => void }) {
  const [rows, setRows] = useState<SgRow[] | null>(null);
  const [orig, setOrig] = useState<any[]>([]);
  const [sgs, setSgs] = useState<any[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    ec2('DescribeSecurityGroupRules', { Filters: [{ Name: 'group-id', Values: [sg.GroupId] }] }).then((r) => {
      const mine = (r.SecurityGroupRules || []).filter((x: any) => !!x.IsEgress === egress);
      setOrig(mine);
      setRows(mine.map(toRow));
    });
    ec2('DescribeSecurityGroups', { Filters: [{ Name: 'vpc-id', Values: [sg.VpcId] }] }).then((r) => setSgs(r.SecurityGroups || []));
  }, [sg.GroupId, sg.VpcId, egress]);

  const upd = (i: number, p: Partial<SgRow>) => setRows((rs) => rs!.map((r, n) => (n === i ? { ...r, ...p } : r)));
  const setPreset = (i: number, preset: string) => {
    const p = RULE_PRESETS[preset];
    upd(i, { preset, proto: p.proto, from: p.from !== undefined ? String(p.from) : '', to: p.to !== undefined ? String(p.to) : '' });
  };
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const keepIds = new Set(rows!.filter((r) => r.orig && same(r)).map((r) => r.orig.SecurityGroupRuleId));
      const revoke = orig.filter((o) => !keepIds.has(o.SecurityGroupRuleId)).map((o) => o.SecurityGroupRuleId);
      const add = rows!.filter((r) => !r.orig || !same(r));
      for (const r of add) if (!r.src) throw new Error(`Every rule needs a ${egress ? 'destination' : 'source'}.`);
      if (revoke.length) await ec2(egress ? 'RevokeSecurityGroupEgress' : 'RevokeSecurityGroupIngress', { GroupId: sg.GroupId, SecurityGroupRuleIds: revoke });
      if (add.length) await ec2(egress ? 'AuthorizeSecurityGroupEgress' : 'AuthorizeSecurityGroupIngress', { GroupId: sg.GroupId, IpPermissions: add.map(permission) });
      close(true);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };
  const fixedPorts = (r: SgRow) => !r.preset.startsWith('Custom') || r.proto === 'icmp';
  return (
    <Modal wide title={`Edit ${egress ? 'outbound' : 'inbound'} rules · ${sg.GroupId}`} onClose={() => close(false)} footer={<>
      <button className="btn link" onClick={() => close(false)}>Cancel</button>
      <button className="btn primary" disabled={busy || !rows} onClick={save}>{busy ? 'Saving…' : 'Save rules'}</button>
    </>}>
      {!rows ? <p className="muted">Loading…</p> : (
        <table className="tbl">
          <thead><tr><th>Type</th><th>Protocol</th><th>Port range</th><th>{egress ? 'Destination' : 'Source'}</th><th>Description</th><th /></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td><Select className="inp sm" value={r.preset} onChange={(e) => setPreset(i, e.target.value)}>{Object.keys(RULE_PRESETS).map((k) => <option key={k}>{k}</option>)}</Select></td>
                <td>{protoName(r.proto)}</td>
                <td>
                  {r.proto === '-1' ? 'All' : fixedPorts(r) ? portText(r.proto, Number(r.from), Number(r.to)) : (
                    <input className="inp sm" style={{ width: 110 }} value={r.from === r.to || !r.to ? r.from : `${r.from}-${r.to}`} placeholder="8080 or 8000-8100"
                      onChange={(e) => { const [a, b] = e.target.value.split('-'); upd(i, { from: a.trim(), to: (b ?? a).trim() }); }} />
                  )}
                </td>
                <td>
                  <input className="inp sm" list={`sgs-${i}`} value={r.src} placeholder="0.0.0.0/0 or sg-…" onChange={(e) => upd(i, { src: e.target.value })} />
                  <datalist id={`sgs-${i}`}>
                    <option value="0.0.0.0/0">Anywhere-IPv4</option>
                    <option value="::/0">Anywhere-IPv6</option>
                    {sgs.map((g) => <option key={g.GroupId} value={g.GroupId}>{g.GroupName}</option>)}
                  </datalist>
                </td>
                <td><input className="inp sm" value={r.desc} onChange={(e) => upd(i, { desc: e.target.value })} /></td>
                <td><button className="btn sm" onClick={() => setRows(rows.filter((_, n) => n !== i))}>Delete</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <button className="btn sm" style={{ marginTop: 10 }} onClick={() => setRows([...(rows || []), { preset: 'Custom TCP', proto: 'tcp', from: '', to: '', src: egress ? '0.0.0.0/0' : '', desc: '' }])}>Add rule</button>
      {err && <Alert type="error">{err}</Alert>}
    </Modal>
  );
}

function SgRulesTable({ sg, egress, onEdit, version }: { sg: any; egress: boolean; onEdit: () => void; version: number }) {
  const [rules, setRules] = useState<any[] | null>(null);
  useEffect(() => {
    ec2('DescribeSecurityGroupRules', { Filters: [{ Name: 'group-id', Values: [sg.GroupId] }] }).then((r) => setRules((r.SecurityGroupRules || []).filter((x: any) => !!x.IsEgress === egress)));
  }, [sg.GroupId, egress, version, sg]);
  return (
    <Container title={`${egress ? 'Outbound' : 'Inbound'} rules (${rules?.length ?? '…'})`} actions={<button className="btn" onClick={onEdit}>Edit {egress ? 'outbound' : 'inbound'} rules</button>}>
      <SimpleTable rows={rules || []} cols={[
        ['Security group rule ID', (r: any) => r.SecurityGroupRuleId],
        ['Type', (r: any) => presetFor(r.IpProtocol, r.FromPort, r.ToPort)],
        ['Protocol', (r: any) => protoName(r.IpProtocol)],
        ['Port range', (r: any) => portText(r.IpProtocol, r.FromPort, r.ToPort)],
        [egress ? 'Destination' : 'Source', (r: any) => ruleSource(r)],
        ['Description', (r: any) => r.Description || '-'],
      ]} empty="No rules: all traffic in this direction is denied" />
    </Container>
  );
}

export function SecurityGroups() {
  const ui = useUI();
  const [version, setVersion] = useState(0);
  const edit = (sg: any, egress: boolean, reload: () => void) =>
    ui.modal((close) => <EditSgRules sg={sg} egress={egress} close={(c) => { close(); if (c) { ui.flash('success', `Rules updated for ${sg.GroupId}`); setVersion((v) => v + 1); reload(); } }} />);
  return (
    <ResourcePage<any>
      title="Security groups"
      desc="Stateful, instance-level virtual firewalls. Rules are allow-only."
      load={async () => (await ec2('DescribeSecurityGroups')).SecurityGroups || []}
      rowKey={(g) => g.GroupId}
      cols={[
        { h: 'Name', r: (g) => nameOf(g) || '-' },
        { h: 'Security group ID', r: (g) => <Copy text={g.GroupId} /> },
        { h: 'Security group name', r: (g) => g.GroupName },
        { h: 'VPC ID', r: (g) => <RLink to={`/vpc/vpcs?q=${g.VpcId}`}>{g.VpcId}</RLink> },
        { h: 'Description', r: (g) => g.Description },
        { h: 'Inbound rules', r: (g) => (g.IpPermissions || []).reduce((a: number, p: any) => a + (p.IpRanges?.length || 0) + (p.UserIdGroupPairs?.length || 0) + (p.Ipv6Ranges?.length || 0) + (p.PrefixListIds?.length || 0), 0) },
        { h: 'Outbound rules', r: (g) => (g.IpPermissionsEgress || []).reduce((a: number, p: any) => a + (p.IpRanges?.length || 0) + (p.UserIdGroupPairs?.length || 0) + (p.Ipv6Ranges?.length || 0) + (p.PrefixListIds?.length || 0), 0) },
      ]}
      create={{
        label: 'Create security group',
        run: (reload) =>
          ui.form({
            title: 'Create security group',
            intro: 'New groups allow all outbound traffic and no inbound traffic. Add inbound rules after creating it.',
            fields: [
              { k: 'name', label: 'Security group name', required: true, placeholder: 'web-sg' },
              { k: 'desc', label: 'Description', required: true, def: 'Managed by PocketCloud' },
              { k: 'vpc', label: 'VPC', type: 'select', options: vpcOptions, required: true },
              { k: 'ssh', label: 'Allow SSH (22) from anywhere', type: 'checkbox' },
              { k: 'http', label: 'Allow HTTP (80) from anywhere', type: 'checkbox' },
              { k: 'https', label: 'Allow HTTPS (443) from anywhere', type: 'checkbox' },
            ],
            run: async (v) => {
              const r = await ec2('CreateSecurityGroup', { GroupName: v.name, Description: v.desc, VpcId: v.vpc, TagSpecifications: [{ ResourceType: 'security-group', Tags: [{ Key: 'Name', Value: v.name }] }] });
              const ports = [v.ssh && 22, v.http && 80, v.https && 443].filter(Boolean) as number[];
              if (ports.length) await ec2('AuthorizeSecurityGroupIngress', { GroupId: r.GroupId, IpPermissions: ports.map((p) => ({ IpProtocol: 'tcp', FromPort: p, ToPort: p, IpRanges: [{ CidrIp: '0.0.0.0/0' }] })) });
            },
          }).then((ok) => ok && reload()),
      }}
      actions={[
        { label: 'Edit inbound rules', enabled: (s) => s.length === 1, run: ([g], reload) => void edit(g, false, reload) },
        { label: 'Edit outbound rules', enabled: (s) => s.length === 1, run: ([g], reload) => void edit(g, true, reload) },
        {
          label: 'Copy to new security group',
          enabled: (s) => s.length === 1,
          run: ([g]) => ui.form({
            title: `Copy ${g.GroupId}`,
            fields: [{ k: 'name', label: 'New name', required: true, def: `${g.GroupName}-copy` }, { k: 'vpc', label: 'VPC', type: 'select', options: vpcOptions, def: g.VpcId, required: true }],
            run: async (v) => {
              const r = await ec2('CreateSecurityGroup', { GroupName: v.name, Description: g.Description, VpcId: v.vpc });
              const strip = (ps: any[]) => ps.map((p) => ({ ...p, UserIdGroupPairs: p.UserIdGroupPairs?.map((u: any) => ({ GroupId: u.GroupId === g.GroupId ? r.GroupId : u.GroupId, Description: u.Description })) }));
              if (g.IpPermissions?.length) await ec2('AuthorizeSecurityGroupIngress', { GroupId: r.GroupId, IpPermissions: strip(g.IpPermissions) });
            },
          }).then((ok) => ok && 'Security group copied'),
        },
        renameAction(ui, (g: any) => g.GroupId),
        deleteAction(ui, 'Delete security groups', (g: any) => g.GroupId, (g) => ec2('DeleteSecurityGroup', { GroupId: g.GroupId }), <p className="muted">Default security groups can't be deleted. Groups in use by instances or ENIs fail to delete.</p>),
      ]}
      detailTitle={(g) => `${g.GroupId} - ${g.GroupName}`}
      detail={(g, reload) => (
        <>
          <ControlPlaneNote what="Security group rules" />
          <Tabs tabs={[
            ['Details', <KV key="d" cols={4} items={[['Security group name', g.GroupName], ['Security group ID', <Copy text={g.GroupId} />], ['Description', g.Description], ['VPC ID', g.VpcId], ['Owner', g.OwnerId], ['Inbound rules count', (g.IpPermissions || []).length], ['Outbound rules count', (g.IpPermissionsEgress || []).length]]} />],
            ['Inbound rules', <SgRulesTable key={`i${version}`} sg={g} egress={false} version={version} onEdit={() => edit(g, false, reload)} />],
            ['Outbound rules', <SgRulesTable key={`o${version}`} sg={g} egress version={version} onEdit={() => edit(g, true, reload)} />],
            ['Tags', tagsTable(g.Tags)],
          ]} />
        </>
      )}
    />
  );
}

/* ---------------- Network ACLs ---------------- */

const NACL_PROTO: Record<string, string> = { tcp: '6', udp: '17', icmp: '1', '-1': '-1' };
type AclRow = { num: string; preset: string; proto: string; from: string; to: string; cidr: string; action: 'allow' | 'deny'; orig?: any };

function EditAcl({ acl, egress, close }: { acl: any; egress: boolean; close: (c: boolean) => void }) {
  const entries = (acl.Entries || []).filter((e: any) => !!e.Egress === egress && e.RuleNumber !== 32767);
  const [rows, setRows] = useState<AclRow[]>(entries.sort((a: any, b: any) => a.RuleNumber - b.RuleNumber).map((e: any) => ({
    num: String(e.RuleNumber), preset: presetFor(e.Protocol, e.PortRange?.From, e.PortRange?.To), proto: e.Protocol,
    from: String(e.PortRange?.From ?? ''), to: String(e.PortRange?.To ?? ''), cidr: e.CidrBlock || e.Ipv6CidrBlock, action: e.RuleAction, orig: e,
  })));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const upd = (i: number, p: Partial<AclRow>) => setRows((rs) => rs.map((r, n) => (n === i ? { ...r, ...p } : r)));
  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const nums = rows.map((r) => Number(r.num));
      for (const e of entries) if (!nums.includes(e.RuleNumber)) await ec2('DeleteNetworkAclEntry', { NetworkAclId: acl.NetworkAclId, RuleNumber: e.RuleNumber, Egress: egress });
      for (const r of rows) {
        const n = Number(r.num);
        if (!n || n < 1 || n > 32766) throw new Error('Rule numbers must be 1–32766.');
        const input: any = { NetworkAclId: acl.NetworkAclId, RuleNumber: n, Egress: egress, Protocol: r.proto, RuleAction: r.action };
        if (r.cidr.includes(':')) input.Ipv6CidrBlock = r.cidr; else input.CidrBlock = r.cidr;
        if (r.proto === '6' || r.proto === '17') input.PortRange = { From: Number(r.from), To: Number(r.to || r.from) };
        if (r.proto === '1') input.IcmpTypeCode = { Type: -1, Code: -1 };
        const existed = entries.some((e: any) => e.RuleNumber === n);
        await ec2(existed ? 'ReplaceNetworkAclEntry' : 'CreateNetworkAclEntry', input);
      }
      close(true);
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };
  return (
    <Modal wide title={`Edit ${egress ? 'outbound' : 'inbound'} rules · ${acl.NetworkAclId}`} onClose={() => close(false)} footer={<>
      <button className="btn link" onClick={() => close(false)}>Cancel</button>
      <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
    </>}>
      <p className="muted">Rules are evaluated in order, lowest number first. NACLs are stateless: allow return traffic (ephemeral ports 1024-65535) explicitly.</p>
      <table className="tbl">
        <thead><tr><th>Rule number</th><th>Type</th><th>Port range</th><th>{egress ? 'Destination' : 'Source'}</th><th>Allow/Deny</th><th /></tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <td><input className="inp sm" style={{ width: 80 }} value={r.num} onChange={(e) => upd(i, { num: e.target.value })} /></td>
              <td>
                <Select className="inp sm" value={r.preset} onChange={(e) => {
                  const p = RULE_PRESETS[e.target.value];
                  upd(i, { preset: e.target.value, proto: NACL_PROTO[p.proto], from: String(p.from ?? ''), to: String(p.to ?? '') });
                }}>{Object.keys(RULE_PRESETS).map((k) => <option key={k}>{k}</option>)}</Select>
              </td>
              <td>
                {r.proto === '6' || r.proto === '17' ? (
                  <input className="inp sm" style={{ width: 120 }} value={r.from === r.to || !r.to ? r.from : `${r.from}-${r.to}`} placeholder="1024-65535"
                    onChange={(e) => { const [a, b] = e.target.value.split('-'); upd(i, { from: a.trim(), to: (b ?? a).trim() }); }} />
                ) : 'All'}
              </td>
              <td><input className="inp sm" value={r.cidr} onChange={(e) => upd(i, { cidr: e.target.value })} /></td>
              <td><Select className="inp sm" value={r.action} onChange={(e) => upd(i, { action: e.target.value as any })}><option value="allow">Allow</option><option value="deny">Deny</option></Select></td>
              <td><button className="btn sm" onClick={() => setRows(rows.filter((_, n) => n !== i))}>Remove</button></td>
            </tr>
          ))}
          <tr><td>*</td><td>All traffic</td><td>All</td><td>0.0.0.0/0</td><td><Status s="failed" /> Deny</td><td /></tr>
        </tbody>
      </table>
      <button className="btn sm" style={{ marginTop: 10 }} onClick={() => {
        const next = Math.max(0, ...rows.map((r) => Number(r.num) || 0)) + 100;
        setRows([...rows, { num: String(Math.ceil(next / 100) * 100), preset: 'Custom TCP', proto: '6', from: '', to: '', cidr: '0.0.0.0/0', action: 'allow' }]);
      }}>Add new rule</button>
      {err && <Alert type="error">{err}</Alert>}
    </Modal>
  );
}

const aclEntries = (acl: any, egress: boolean) => (
  <SimpleTable rows={(acl.Entries || []).filter((e: any) => !!e.Egress === egress).sort((a: any, b: any) => a.RuleNumber - b.RuleNumber)} cols={[
    ['Rule number', (e: any) => (e.RuleNumber === 32767 ? '*' : e.RuleNumber)],
    ['Type', (e: any) => presetFor(e.Protocol, e.PortRange?.From, e.PortRange?.To)],
    ['Protocol', (e: any) => protoName(e.Protocol)],
    ['Port range', (e: any) => (e.PortRange ? portText('tcp', e.PortRange.From, e.PortRange.To) : 'All')],
    [egress ? 'Destination' : 'Source', (e: any) => e.CidrBlock || e.Ipv6CidrBlock],
    ['Allow/Deny', (e: any) => <Status s={e.RuleAction === 'allow' ? 'available' : 'failed'} />],
  ]} />
);

export function NetworkAcls() {
  const ui = useUI();
  const edit = (acl: any, egress: boolean, reload: () => void) =>
    ui.modal((close) => <EditAcl acl={acl} egress={egress} close={(c) => { close(); if (c) { ui.flash('success', `Rules updated for ${acl.NetworkAclId}`); reload(); } }} />);
  const editAssoc = (acl: any, reload: () => void) =>
    ui.form({
      title: `Edit subnet associations · ${acl.NetworkAclId}`,
      submit: 'Save changes',
      intro: 'Each subnet is associated with exactly one network ACL. Removing a subnet here moves it back to the default ACL.',
      fields: [{ k: 'subnets', label: 'Subnets', type: 'multiselect', def: (acl.Associations || []).map((a: any) => a.SubnetId), options: subnetOptions(acl.VpcId) }],
      run: async (v) => {
        const all = (await ec2('DescribeNetworkAcls', { Filters: [{ Name: 'vpc-id', Values: [acl.VpcId] }] })).NetworkAcls || [];
        const def = all.find((n: any) => n.IsDefault);
        const assocOf = (sid: string) => all.flatMap((n: any) => n.Associations || []).find((a: any) => a.SubnetId === sid);
        for (const sid of v.subnets) {
          const a = assocOf(sid);
          if (a && a.NetworkAclId !== acl.NetworkAclId) await ec2('ReplaceNetworkAclAssociation', { AssociationId: a.NetworkAclAssociationId, NetworkAclId: acl.NetworkAclId });
        }
        for (const a of acl.Associations || []) {
          if (!v.subnets.includes(a.SubnetId) && def && def.NetworkAclId !== acl.NetworkAclId) await ec2('ReplaceNetworkAclAssociation', { AssociationId: a.NetworkAclAssociationId, NetworkAclId: def.NetworkAclId });
        }
      },
    }).then((ok) => ok && reload());
  return (
    <ResourcePage<any>
      title="Network ACLs"
      desc="Stateless, subnet-level rules evaluated in number order. Supports allow and deny."
      load={async () => (await ec2('DescribeNetworkAcls')).NetworkAcls || []}
      rowKey={(n) => n.NetworkAclId}
      cols={[
        { h: 'Name', r: (n) => nameOf(n) || '-' },
        { h: 'Network ACL ID', r: (n) => <Copy text={n.NetworkAclId} /> },
        { h: 'Associated with', r: (n) => `${(n.Associations || []).length} subnet${(n.Associations || []).length === 1 ? '' : 's'}` },
        { h: 'Default', r: (n) => (n.IsDefault ? 'Yes' : 'No') },
        { h: 'VPC ID', r: (n) => n.VpcId },
        { h: 'Inbound rules', r: (n) => (n.Entries || []).filter((e: any) => !e.Egress).length },
        { h: 'Outbound rules', r: (n) => (n.Entries || []).filter((e: any) => e.Egress).length },
      ]}
      create={{
        label: 'Create network ACL',
        run: (reload) => ui.form({
          title: 'Create network ACL',
          intro: 'Custom network ACLs deny all traffic until you add rules.',
          fields: [{ k: 'name', label: 'Name' }, { k: 'vpc', label: 'VPC', type: 'select', options: vpcOptions, required: true }],
          run: (v) => ec2('CreateNetworkAcl', { VpcId: v.vpc, TagSpecifications: v.name ? [{ ResourceType: 'network-acl', Tags: [{ Key: 'Name', Value: v.name }] }] : undefined }),
        }).then((ok) => ok && reload()),
      }}
      actions={[
        { label: 'Edit inbound rules', enabled: (s) => s.length === 1, run: ([n], reload) => void edit(n, false, reload) },
        { label: 'Edit outbound rules', enabled: (s) => s.length === 1, run: ([n], reload) => void edit(n, true, reload) },
        { label: 'Edit subnet associations', enabled: (s) => s.length === 1, run: ([n], reload) => void editAssoc(n, reload) },
        renameAction(ui, (n: any) => n.NetworkAclId),
        deleteAction(ui, 'Delete network ACL', (n: any) => n.NetworkAclId, (n) => ec2('DeleteNetworkAcl', { NetworkAclId: n.NetworkAclId })),
      ]}
      detail={(n, reload) => (
        <>
          <ControlPlaneNote what="Network ACL rules" />
          <Tabs tabs={[
            ['Details', <KV key="d" cols={4} items={[['Network ACL ID', <Copy text={n.NetworkAclId} />], ['Default', n.IsDefault ? 'Yes' : 'No'], ['VPC ID', n.VpcId], ['Owner', n.OwnerId]]} />],
            ['Inbound rules', <Container key="i" title="Inbound rules" actions={<button className="btn" onClick={() => edit(n, false, reload)}>Edit inbound rules</button>}>{aclEntries(n, false)}</Container>],
            ['Outbound rules', <Container key="o" title="Outbound rules" actions={<button className="btn" onClick={() => edit(n, true, reload)}>Edit outbound rules</button>}>{aclEntries(n, true)}</Container>],
            ['Subnet associations', <Container key="s" title="Subnet associations" actions={<button className="btn" onClick={() => editAssoc(n, reload)}>Edit subnet associations</button>}>
              <SimpleTable rows={n.Associations || []} cols={[['Subnet ID', (a: any) => <RLink to={`/vpc/subnets?q=${a.SubnetId}`}>{a.SubnetId}</RLink>], ['Association ID', (a: any) => a.NetworkAclAssociationId]]} />
            </Container>],
            ['Tags', tagsTable(n.Tags)],
          ]} />
        </>
      )}
    />
  );
}
