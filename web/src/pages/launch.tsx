import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ec2, getJson, nameOf } from '../api';
import { Container, MultiSelect, useUI, Alert, Select } from '../ui';
import { Icon } from '../icons';

const FEATURED = ['ubuntu-noble-24.04', 'al2023', 'amzn2', 'debian-12', 'alpine', 'ubuntu-jammy'];

export function Launch() {
  const ui = useUI();
  const nav = useNavigate();
  const [images, setImages] = useState<any[]>([]);
  const [types, setTypes] = useState<any[]>([]);
  const [keys, setKeys] = useState<any[]>([]);
  const [vpcs, setVpcs] = useState<any[]>([]);
  const [subnets, setSubnets] = useState<any[]>([]);
  const [sgs, setSgs] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [f, setF] = useState({
    name: '', image: '', type: 't3.micro', key: '', vpc: '', subnet: '', publicIp: true,
    sgMode: 'new' as 'new' | 'existing', sgName: '', ssh: true, http: false, https: false, sgIds: [] as string[],
    size: 8, volType: 'gp3', userData: '', count: 1,
  });
  const set = (p: Partial<typeof f>) => setF((o) => ({ ...o, ...p }));

  useEffect(() => {
    Promise.all([ec2('DescribeImages'), ec2('DescribeInstanceTypes'), getJson('/api/meta'), ec2('DescribeKeyPairs'), ec2('DescribeVpcs')]).then(([im, it, meta, kp, vp]) => {
      // Instances are Linux containers, so Windows AMIs can't boot.
      const imgs = (im.Images || []).filter((i: any) => i.Platform !== 'windows' && !/windows/i.test(`${i.Name} ${i.PlatformDetails}`));
      imgs.sort((a: any, b: any) => (FEATURED.findIndex((k) => a.Name?.includes(k)) + 99) % 99 - (FEATURED.findIndex((k) => b.Name?.includes(k)) + 99) % 99);
      setImages(imgs);
      setTypes((it.InstanceTypes || []).filter((t: any) => meta.allowedTypes.includes(t.InstanceType)).sort((a: any, b: any) => a.MemoryInfo.SizeInMiB - b.MemoryInfo.SizeInMiB));
      setKeys(kp.KeyPairs || []);
      const v = vp.Vpcs || [];
      setVpcs(v);
      const def = v.find((x: any) => x.IsDefault) || v[0];
      setF((o) => ({ ...o, image: imgs.find((i: any) => i.Architecture === 'x86_64')?.ImageId || '', vpc: def?.VpcId || '', sgName: `launch-wizard-${Math.floor(Math.random() * 1000)}` }));
    });
  }, []);

  useEffect(() => {
    if (!f.vpc) return;
    const flt = { Filters: [{ Name: 'vpc-id', Values: [f.vpc] }] };
    ec2('DescribeSubnets', flt).then((r) => setSubnets(r.Subnets || []));
    ec2('DescribeSecurityGroups', flt).then((r) => setSgs(r.SecurityGroups || []));
    set({ subnet: '', sgIds: [] });
  }, [f.vpc]);

  useEffect(() => {
    const s = subnets.find((x) => x.SubnetId === f.subnet);
    if (s) set({ publicIp: !!s.MapPublicIpOnLaunch });
  }, [f.subnet]);

  const image = images.find((i) => i.ImageId === f.image);
  const type = types.find((t) => t.InstanceType === f.type);
  const arch = image?.Architecture;
  const typeArch = (t: any) => t.ProcessorInfo?.SupportedArchitectures || [];
  const compatible = useMemo(() => types.filter((t) => !arch || typeArch(t).includes(arch)), [types, arch]);
  useEffect(() => {
    if (compatible.length && !compatible.some((t) => t.InstanceType === f.type)) set({ type: compatible.find((t) => /micro/.test(t.InstanceType))?.InstanceType || compatible[0].InstanceType });
  }, [compatible]);

  const createKey = () =>
    ui.form({
      title: 'Create key pair',
      submit: 'Create key pair',
      intro: 'The private key downloads once. CloudLab does not keep a copy.',
      fields: [
        { k: 'name', label: 'Key pair name', required: true, def: `lab-key-${Math.floor(Math.random() * 1000)}` },
        { k: 'type', label: 'Key pair type', type: 'select', def: 'ed25519', options: [{ value: 'ed25519', label: 'ED25519' }, { value: 'rsa', label: 'RSA' }] },
      ],
      run: async (v) => {
        const r = await ec2('CreateKeyPair', { KeyName: v.name, KeyType: v.type, KeyFormat: 'pem' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([r.KeyMaterial], { type: 'application/x-pem-file' }));
        a.download = `${v.name}.pem`;
        a.click();
        setKeys((await ec2('DescribeKeyPairs')).KeyPairs || []);
        set({ key: v.name });
      },
    });

  const launch = async () => {
    setBusy(true);
    setErr('');
    try {
      if (!f.image) throw new Error('Choose an AMI.');
      let groups = f.sgIds;
      if (f.sgMode === 'new') {
        const g = await ec2('CreateSecurityGroup', { GroupName: f.sgName, Description: `${f.sgName} created ${new Date().toISOString()}`, VpcId: f.vpc, TagSpecifications: [{ ResourceType: 'security-group', Tags: [{ Key: 'Name', Value: f.sgName }] }] });
        const ports = [f.ssh && 22, f.http && 80, f.https && 443].filter(Boolean) as number[];
        if (ports.length) await ec2('AuthorizeSecurityGroupIngress', { GroupId: g.GroupId, IpPermissions: ports.map((p) => ({ IpProtocol: 'tcp', FromPort: p, ToPort: p, IpRanges: [{ CidrIp: '0.0.0.0/0' }] })) });
        groups = [g.GroupId];
      }
      const input: any = {
        ImageId: f.image, InstanceType: f.type, MinCount: f.count, MaxCount: f.count,
        KeyName: f.key || undefined,
        UserData: f.userData ? btoa(unescape(encodeURIComponent(f.userData))) : undefined,
        BlockDeviceMappings: [{ DeviceName: image?.RootDeviceName || '/dev/xvda', Ebs: { VolumeSize: f.size, VolumeType: f.volType, DeleteOnTermination: true } }],
        TagSpecifications: f.name ? [{ ResourceType: 'instance', Tags: [{ Key: 'Name', Value: f.name }] }] : undefined,
      };
      const subnet = f.subnet || subnets[0]?.SubnetId;
      if (subnet) input.NetworkInterfaces = [{ DeviceIndex: 0, SubnetId: subnet, Groups: groups.length ? groups : undefined, AssociatePublicIpAddress: f.publicIp }];
      else if (groups.length) input.SecurityGroupIds = groups;
      const r = await ec2('RunInstances', input);
      ui.flash('success', `Launched ${(r.Instances || []).map((i: any) => i.InstanceId).join(', ')}`);
      nav('/ec2/instances');
    } catch (e: any) {
      setErr(e.message);
      setBusy(false);
    }
  };

  return (
    <div className="page">
      <div className="page-head"><div><h1>Launch an instance</h1><p className="muted">Each instance is a real container sized to its instance type (vCPU and memory limits).</p></div></div>
      <div className="wizard">
        <div>
          <Container title="Name and tags">
            <label className="field"><span>Name</span><input value={f.name} placeholder="e.g. My Web Server" onChange={(e) => set({ name: e.target.value })} /></label>
          </Container>

          <Container title="Application and OS Images (Amazon Machine Image)">
            <div className="cards">
              {images.slice(0, 12).map((i) => (
                <button key={i.ImageId} className={`card-opt ${f.image === i.ImageId ? 'on' : ''}`} onClick={() => set({ image: i.ImageId })}>
                  <b>{i.Name?.split('/').pop()?.slice(0, 40)}</b>
                  <small>{i.ImageId} · {i.Architecture}</small>
                </button>
              ))}
            </div>
            <label className="field" style={{ marginTop: 12 }}>
              <span>Or choose any AMI</span>
              <Select value={f.image} onChange={(e) => set({ image: e.target.value })}>
                {images.map((i) => <option key={i.ImageId} value={i.ImageId} data-desc={`${i.ImageId} · ${i.Architecture}`}>{i.Name?.split('/').pop()}</option>)}
              </Select>
            </label>
          </Container>

          <Container title="Instance type" desc="Lab limit: t3.small (2 vCPU, 2 GiB) at most. Only types matching the AMI architecture are shown.">
            <div className="cards">
              {compatible.map((t) => (
                <button key={t.InstanceType} className={`card-opt ${f.type === t.InstanceType ? 'on' : ''}`} onClick={() => set({ type: t.InstanceType })}>
                  <b>{t.InstanceType}</b>
                  <small>{t.VCpuInfo?.DefaultVCpus} vCPU · {(t.MemoryInfo?.SizeInMiB / 1024).toFixed(2)} GiB · {typeArch(t).join('/')}</small>
                </button>
              ))}
            </div>
          </Container>

          <Container title="Key pair (login)">
            <label className="field">
              <span>Key pair name</span>
              <small>The browser terminal (Connect) works without a key pair.</small>
              <div className="field-row">
                <Select value={f.key} onChange={(e) => set({ key: e.target.value })}>
                  <option value="">Proceed without a key pair</option>
                  {keys.map((k) => <option key={k.KeyName}>{k.KeyName}</option>)}
                </Select>
                <button type="button" className="btn" onClick={createKey}><Icon name="add" />Create new key pair</button>
              </div>
            </label>
          </Container>

          <Container title="Network settings">
            <div className="grid2">
              <label className="field">
                <span>VPC</span>
                <Select value={f.vpc} onChange={(e) => set({ vpc: e.target.value })}>
                  {vpcs.map((v) => <option key={v.VpcId} value={v.VpcId} data-desc={[nameOf(v) && v.VpcId, v.CidrBlock, v.IsDefault && 'default'].filter(Boolean).join(' · ')}>{nameOf(v) || v.VpcId}</option>)}
                </Select>
              </label>
              <label className="field">
                <span>Subnet</span>
                <Select value={f.subnet} onChange={(e) => set({ subnet: e.target.value })}>
                  <option value="">No preference</option>
                  {subnets.map((s) => <option key={s.SubnetId} value={s.SubnetId} data-desc={[nameOf(s) && s.SubnetId, s.CidrBlock, s.AvailabilityZone].filter(Boolean).join(' · ')}>{nameOf(s) || s.SubnetId}</option>)}
                </Select>
              </label>
            </div>
            <label className="check"><input type="checkbox" checked={f.publicIp} onChange={(e) => set({ publicIp: e.target.checked })} /> Auto-assign public IP</label>
            <div className="field">
              <span>Firewall (security groups)</span>
              <div className="row">
                <label className="check"><input type="radio" checked={f.sgMode === 'new'} onChange={() => set({ sgMode: 'new' })} /> Create security group</label>
                <label className="check"><input type="radio" checked={f.sgMode === 'existing'} onChange={() => set({ sgMode: 'existing' })} /> Select existing security group</label>
              </div>
            </div>
            {f.sgMode === 'new' ? (
              <>
                <label className="field"><span>Security group name</span><input value={f.sgName} onChange={(e) => set({ sgName: e.target.value })} /></label>
                <label className="check"><input type="checkbox" checked={f.ssh} onChange={(e) => set({ ssh: e.target.checked })} /> Allow SSH traffic from Anywhere (0.0.0.0/0)</label>
                <label className="check"><input type="checkbox" checked={f.https} onChange={(e) => set({ https: e.target.checked })} /> Allow HTTPS traffic from the internet</label>
                <label className="check"><input type="checkbox" checked={f.http} onChange={(e) => set({ http: e.target.checked })} /> Allow HTTP traffic from the internet</label>
              </>
            ) : (
              <MultiSelect options={sgs.map((g) => ({ value: g.GroupId, label: `${g.GroupName} (${g.GroupId})` }))} value={f.sgIds} onChange={(v) => set({ sgIds: v })} />
            )}
          </Container>

          <Container title="Configure storage">
            <div className="storage-row">
              <span>1x</span>
              <input className="inp" type="number" min={1} max={30} value={f.size} aria-label="Root volume size (GiB)" onChange={(e) => set({ size: Number(e.target.value) })} />
              <span>GiB</span>
              <Select value={f.volType} onChange={(e) => set({ volType: e.target.value })}>
                {['gp3', 'gp2', 'standard'].map((x) => <option key={x}>{x}</option>)}
              </Select>
              <span className="muted">Root volume ({image?.RootDeviceName || '/dev/xvda'}, deleted on termination)</span>
            </div>
          </Container>

          <Container title="Advanced details">
            <label className="field">
              <span>User data</span>
              <small>Runs on first boot. For example: <code>apt-get update && apt-get install -y nginx</code></small>
              <textarea rows={6} value={f.userData} placeholder={'#!/bin/bash\n'} onChange={(e) => set({ userData: e.target.value })} />
            </label>
          </Container>
        </div>

        <div className="summary">
          <Container title="Summary">
            <label className="field"><span>Number of instances</span><input type="number" min={1} max={5} value={f.count} onChange={(e) => set({ count: Math.max(1, Math.min(5, Number(e.target.value))) })} /></label>
            <p><b>Software Image (AMI)</b><br /><span className="muted" title={image?.Name}>{image?.Name?.split('/').pop() || '-'}</span></p>
            <p><b>Virtual server type</b><br /><span className="muted">{f.type}{type ? ` · ${type.VCpuInfo?.DefaultVCpus} vCPU · ${(type.MemoryInfo?.SizeInMiB / 1024).toFixed(1)} GiB` : ''}</span></p>
            <p><b>Firewall</b><br /><span className="muted">{f.sgMode === 'new' ? `New: ${f.sgName}` : f.sgIds.join(', ') || 'VPC default'}</span></p>
            <p><b>Storage</b><br /><span className="muted">{f.size} GiB {f.volType}</span></p>
            {err && <Alert type="error">{err}</Alert>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn link" onClick={() => nav('/ec2/instances')}>Cancel</button>
              <button className="btn primary" disabled={busy} onClick={launch}>{busy ? 'Launching…' : 'Launch instance'}</button>
            </div>
          </Container>
        </div>
      </div>
    </div>
  );
}
