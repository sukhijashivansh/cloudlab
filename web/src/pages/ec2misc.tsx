import React, { useEffect, useState } from 'react';
import { ec2, getJson, nameOf, nameTags } from '../api';
import { ago, deleteAction, renameAction } from '../common';
import { azOptions, instanceOptions, sgOptions, subnetOptions } from '../options';
import { Copy, KV, Modal, ResourcePage, RLink, Status, Tabs, tagsTable, useUI } from '../ui';

export function InstanceTypes() {
  const [allowed, setAllowed] = useState<string[]>([]);
  useEffect(() => void getJson('/api/meta').then((m) => setAllowed(m.allowedTypes)), []);
  return (
    <ResourcePage<any>
      title="Instance types"
      desc="Lab limit: anything up to t3.small (2 vCPU, 2 GiB) can be launched. Larger types are listed for reference."
      load={async () => ((await ec2('DescribeInstanceTypes')).InstanceTypes || []).sort((a: any, b: any) => a.MemoryInfo?.SizeInMiB - b.MemoryInfo?.SizeInMiB)}
      rowKey={(t) => t.InstanceType}
      cols={[
        { h: 'Instance type', r: (t) => <b>{t.InstanceType}</b> },
        { h: 'Lab', r: (t) => (allowed.includes(t.InstanceType) ? <Status s="available" /> : <span className="muted">over limit</span>) },
        { h: 'vCPUs', r: (t) => t.VCpuInfo?.DefaultVCpus },
        { h: 'Architecture', r: (t) => (t.ProcessorInfo?.SupportedArchitectures || []).join(', ') },
        { h: 'Memory (GiB)', r: (t) => (t.MemoryInfo?.SizeInMiB / 1024).toFixed(2) },
        { h: 'Network performance', r: (t) => t.NetworkInfo?.NetworkPerformance },
        { h: 'Burstable', r: (t) => (t.BurstablePerformanceSupported ? 'Yes' : 'No') },
      ]}
    />
  );
}

export function Amis() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="AMIs"
      load={async () => (await ec2('DescribeImages')).Images || []}
      rowKey={(a) => a.ImageId}
      cols={[
        { h: 'Name', r: (a) => a.Name },
        { h: 'AMI ID', r: (a) => <Copy text={a.ImageId} /> },
        { h: 'Architecture', r: (a) => a.Architecture },
        { h: 'Platform', r: (a) => a.PlatformDetails || a.Platform || 'Linux/UNIX' },
        { h: 'Status', r: (a) => <Status s={a.State} /> },
        { h: 'Owner', r: (a) => a.ImageOwnerAlias || a.OwnerId },
        { h: 'Root device', r: (a) => a.RootDeviceType },
      ]}
      actions={[deleteAction(ui, 'Deregister AMI', (a: any) => a.ImageId, (a) => ec2('DeregisterImage', { ImageId: a.ImageId }))]}
      detail={(a) => <KV cols={3} items={[['AMI ID', a.ImageId], ['Name', a.Name], ['Description', a.Description], ['Architecture', a.Architecture], ['Virtualization', a.VirtualizationType], ['Root device name', a.RootDeviceName], ['Creation date', a.CreationDate], ['Public', String(a.Public)], ['Hypervisor', a.Hypervisor]]} />}
    />
  );
}

export function Volumes() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Volumes"
      load={async () => (await ec2('DescribeVolumes')).Volumes || []}
      rowKey={(v) => v.VolumeId}
      facet={{ label: 'Volume state', of: (v) => v.State, values: ['available', 'in-use', 'creating'] }}
      gone={(v) => ['deleting', 'deleted'].includes(v.State)}
      cols={[
        { h: 'Name', r: (v) => nameOf(v) || '-' },
        { h: 'Volume ID', r: (v) => <Copy text={v.VolumeId} /> },
        { h: 'Type', r: (v) => v.VolumeType },
        { h: 'Size', r: (v) => `${v.Size} GiB` },
        { h: 'IOPS', r: (v) => v.Iops ?? '-' },
        { h: 'Volume state', r: (v) => <Status s={v.State} /> },
        { h: 'Attached resources', r: (v) => (v.Attachments || []).map((a: any) => `${a.InstanceId} (${a.Device})`).join(', ') || '-' },
        { h: 'Availability Zone', r: (v) => v.AvailabilityZone },
        { h: 'Created', r: (v) => ago(v.CreateTime) },
      ]}
      create={{
        label: 'Create volume',
        run: (reload) => ui.form({
          title: 'Create volume',
          fields: [
            { k: 'name', label: 'Name' },
            { k: 'type', label: 'Volume type', type: 'select', def: 'gp3', options: ['gp3', 'gp2', 'io1', 'io2', 'st1', 'sc1', 'standard'].map((x) => ({ value: x, label: x })) },
            { k: 'size', label: 'Size (GiB)', type: 'number', def: '8', required: true, help: 'Lab volumes are capped at 30 GiB.' },
            { k: 'az', label: 'Availability Zone', type: 'select', options: azOptions, required: true, def: 'us-east-1a' },
            { k: 'snap', label: 'Snapshot ID', type: 'select', options: async () => ((await ec2('DescribeSnapshots', { OwnerIds: ['self'] })).Snapshots || []).map((s: any) => ({ value: s.SnapshotId, label: `${s.SnapshotId} (${s.VolumeSize} GiB)` })) },
          ],
          run: (v) => {
            if (Number(v.size) > 30) throw new Error('Lab limit: volumes up to 30 GiB.');
            return ec2('CreateVolume', { VolumeType: v.type, Size: Number(v.size), AvailabilityZone: v.az, SnapshotId: v.snap || undefined, TagSpecifications: nameTags('volume', v.name) });
          },
        }).then((ok) => ok && reload()),
      }}
      actions={[
        {
          label: 'Attach volume',
          enabled: (s) => s.length === 1 && s[0].State === 'available',
          run: ([v]) => ui.form({
            title: `Attach volume · ${v.VolumeId}`,
            submit: 'Attach volume',
            fields: [
              { k: 'inst', label: 'Instance', type: 'select', required: true, options: async () => (await instanceOptions()()) },
              { k: 'dev', label: 'Device name', required: true, def: '/dev/sdf' },
            ],
            run: (x) => ec2('AttachVolume', { VolumeId: v.VolumeId, InstanceId: x.inst, Device: x.dev }),
          }).then((ok) => ok && 'Volume attached'),
        },
        {
          label: 'Detach volume',
          enabled: (s) => s.length === 1 && s[0].State === 'in-use',
          run: async ([v]) => (await ec2('DetachVolume', { VolumeId: v.VolumeId }), 'Volume detaching'),
        },
        {
          label: 'Modify volume',
          enabled: (s) => s.length === 1,
          run: ([v]) => ui.form({
            title: `Modify volume · ${v.VolumeId}`,
            submit: 'Modify',
            fields: [
              { k: 'type', label: 'Volume type', type: 'select', def: v.VolumeType, options: ['gp3', 'gp2', 'io1', 'io2', 'st1', 'sc1'].map((x) => ({ value: x, label: x })) },
              { k: 'size', label: 'Size (GiB)', type: 'number', def: String(v.Size), help: 'Volumes can only grow.' },
            ],
            run: (x) => {
              if (Number(x.size) > 30) throw new Error('Lab limit: volumes up to 30 GiB.');
              return ec2('ModifyVolume', { VolumeId: v.VolumeId, VolumeType: x.type, Size: Number(x.size) });
            },
          }).then((ok) => ok && 'Volume modification requested'),
        },
        {
          label: 'Create snapshot',
          enabled: (s) => s.length === 1,
          run: ([v]) => ui.form({
            title: `Create snapshot · ${v.VolumeId}`,
            fields: [{ k: 'desc', label: 'Description' }, { k: 'name', label: 'Name' }],
            run: (x) => ec2('CreateSnapshot', { VolumeId: v.VolumeId, Description: x.desc || undefined, TagSpecifications: nameTags('snapshot', x.name) }),
          }).then((ok) => ok && 'Snapshot created'),
        },
        renameAction(ui, (v: any) => v.VolumeId),
        deleteAction(ui, 'Delete volume', (v: any) => v.VolumeId, (v) => ec2('DeleteVolume', { VolumeId: v.VolumeId })),
      ]}
      detail={(v) => <Tabs tabs={[
        ['Details', <KV key="d" cols={4} items={[['Volume ID', v.VolumeId], ['Size', `${v.Size} GiB`], ['Type', v.VolumeType], ['State', <Status s={v.State} />], ['IOPS', v.Iops], ['Throughput', v.Throughput], ['Encrypted', String(v.Encrypted)], ['Snapshot', v.SnapshotId], ['AZ', v.AvailabilityZone], ['Created', new Date(v.CreateTime).toLocaleString()]]} />],
        ['Tags', tagsTable(v.Tags)],
      ]} />}
    />
  );
}

export function Snapshots() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Snapshots"
      load={async () => (await ec2('DescribeSnapshots', { OwnerIds: ['self'] })).Snapshots || []}
      rowKey={(s) => s.SnapshotId}
      gone={(s) => s.State === 'deleting'}
      cols={[
        { h: 'Name', r: (s) => nameOf(s) || '-' },
        { h: 'Snapshot ID', r: (s) => <Copy text={s.SnapshotId} /> },
        { h: 'Volume size', r: (s) => `${s.VolumeSize} GiB` },
        { h: 'Description', r: (s) => s.Description || '-' },
        { h: 'Snapshot status', r: (s) => <Status s={s.State} /> },
        { h: 'Started', r: (s) => ago(s.StartTime) },
        { h: 'Progress', r: (s) => s.Progress },
        { h: 'Volume', r: (s) => s.VolumeId },
      ]}
      actions={[
        {
          label: 'Create volume from snapshot',
          enabled: (s) => s.length === 1,
          run: ([s]) => ui.form({
            title: `Create volume from ${s.SnapshotId}`,
            fields: [{ k: 'az', label: 'Availability Zone', type: 'select', options: azOptions, required: true, def: 'us-east-1a' }, { k: 'size', label: 'Size (GiB)', type: 'number', def: String(s.VolumeSize) }],
            run: (x) => ec2('CreateVolume', { SnapshotId: s.SnapshotId, AvailabilityZone: x.az, Size: Number(x.size), VolumeType: 'gp3' }),
          }).then((ok) => ok && 'Volume created'),
        },
        renameAction(ui, (s: any) => s.SnapshotId),
        deleteAction(ui, 'Delete snapshot', (s: any) => s.SnapshotId, (s) => ec2('DeleteSnapshot', { SnapshotId: s.SnapshotId })),
      ]}
    />
  );
}

export function ElasticIps() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Elastic IP addresses"
      load={async () => (await ec2('DescribeAddresses')).Addresses || []}
      rowKey={(a) => a.AllocationId}
      cols={[
        { h: 'Name', r: (a) => nameOf(a) || '-' },
        { h: 'Allocated IPv4 address', r: (a) => <Copy text={a.PublicIp} /> },
        { h: 'Type', r: (a) => 'Public IP' },
        { h: 'Allocation ID', r: (a) => a.AllocationId },
        { h: 'Associated instance ID', r: (a) => (a.InstanceId ? <RLink to={`/ec2/instances?q=${a.InstanceId}`}>{a.InstanceId}</RLink> : '-') },
        { h: 'Private IP address', r: (a) => a.PrivateIpAddress || '-' },
        { h: 'Association ID', r: (a) => a.AssociationId || '-' },
        { h: 'Network interface', r: (a) => a.NetworkInterfaceId || '-' },
      ]}
      create={{
        label: 'Allocate Elastic IP address',
        run: (reload) => ui.form({
          title: 'Allocate Elastic IP address',
          submit: 'Allocate',
          fields: [{ k: 'border', label: 'Network border group', def: 'us-east-1' }, { k: 'name', label: 'Name tag' }],
          run: (v) => ec2('AllocateAddress', { Domain: 'vpc', NetworkBorderGroup: v.border || undefined, TagSpecifications: nameTags('elastic-ip', v.name) }),
        }).then((ok) => ok && reload()),
      }}
      actions={[
        {
          label: 'Associate Elastic IP address',
          enabled: (s) => s.length === 1 && !s[0].AssociationId,
          run: ([a]) => ui.form({
            title: `Associate ${a.PublicIp}`,
            submit: 'Associate',
            fields: [
              { k: 'kind', label: 'Resource type', type: 'select', def: 'instance', options: [{ value: 'instance', label: 'Instance' }, { value: 'eni', label: 'Network interface' }] },
              { k: 'inst', label: 'Instance', type: 'select', options: instanceOptions(['running', 'stopped']), show: (v) => v.kind === 'instance' },
              { k: 'eni', label: 'Network interface', type: 'select', show: (v) => v.kind === 'eni', options: async () => ((await ec2('DescribeNetworkInterfaces')).NetworkInterfaces || []).map((n: any) => ({ value: n.NetworkInterfaceId, label: `${n.NetworkInterfaceId} ${n.PrivateIpAddress}` })) },
              { k: 'realloc', label: 'Allow this Elastic IP address to be reassociated', type: 'checkbox' },
            ],
            run: (v) => ec2('AssociateAddress', { AllocationId: a.AllocationId, InstanceId: v.kind === 'instance' ? v.inst : undefined, NetworkInterfaceId: v.kind === 'eni' ? v.eni : undefined, AllowReassociation: v.realloc }),
          }).then((ok) => ok && 'Elastic IP associated'),
        },
        { label: 'Disassociate Elastic IP address', enabled: (s) => s.length === 1 && !!s[0].AssociationId, run: async ([a]) => (await ec2('DisassociateAddress', { AssociationId: a.AssociationId }), 'Elastic IP disassociated') },
        renameAction(ui, (a: any) => a.AllocationId),
        deleteAction(ui, 'Release Elastic IP addresses', (a: any) => `${a.PublicIp} (${a.AllocationId})`, (a) => ec2('ReleaseAddress', { AllocationId: a.AllocationId })),
      ]}
    />
  );
}

function download(name: string, text: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/x-pem-file' }));
  a.download = name;
  a.click();
}

export function KeyPairs() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Key pairs"
      load={async () => (await ec2('DescribeKeyPairs')).KeyPairs || []}
      rowKey={(k) => k.KeyPairId || k.KeyName}
      cols={[
        { h: 'Name', r: (k) => k.KeyName },
        { h: 'Type', r: (k) => k.KeyType },
        { h: 'Created', r: (k) => ago(k.CreateTime) },
        { h: 'Fingerprint', r: (k) => <code>{k.KeyFingerprint}</code> },
        { h: 'ID', r: (k) => k.KeyPairId },
      ]}
      create={{
        label: 'Create key pair',
        run: (reload) => ui.form({
          title: 'Create key pair',
          submit: 'Create key pair',
          intro: 'The private key downloads once. PocketCloud does not keep a copy.',
          fields: [
            { k: 'name', label: 'Name', required: true, placeholder: 'my-lab-key' },
            { k: 'type', label: 'Key pair type', type: 'select', def: 'rsa', options: [{ value: 'rsa', label: 'RSA' }, { value: 'ed25519', label: 'ED25519' }] },
            { k: 'fmt', label: 'Private key file format', type: 'select', def: 'pem', options: [{ value: 'pem', label: '.pem (OpenSSH)' }, { value: 'ppk', label: '.ppk (PuTTY)' }] },
          ],
          run: async (v) => {
            const r = await ec2('CreateKeyPair', { KeyName: v.name, KeyType: v.type, KeyFormat: v.fmt });
            if (r.KeyMaterial) download(`${v.name}.${v.fmt}`, r.KeyMaterial);
          },
        }).then((ok) => ok && reload()),
      }}
      actions={[
        {
          label: 'Import key pair',
          enabled: () => true,
          run: () => ui.form({
            title: 'Import key pair',
            submit: 'Import',
            fields: [{ k: 'name', label: 'Name', required: true }, { k: 'pub', label: 'Public key contents', type: 'textarea', required: true, placeholder: 'ssh-ed25519 AAAA… you@host' }],
            run: (v) => ec2('ImportKeyPair', { KeyName: v.name, PublicKeyMaterial: btoa(v.pub.trim()) }),
          }).then((ok) => ok && 'Key pair imported'),
        },
        deleteAction(ui, 'Delete key pair', (k: any) => k.KeyName, (k) => ec2('DeleteKeyPair', { KeyName: k.KeyName })),
      ]}
    />
  );
}

export function NetworkInterfaces() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Network interfaces"
      load={async () => (await ec2('DescribeNetworkInterfaces')).NetworkInterfaces || []}
      rowKey={(n) => n.NetworkInterfaceId}
      cols={[
        { h: 'Name', r: (n) => nameOf({ Tags: n.TagSet }) || '-' },
        { h: 'Network interface ID', r: (n) => <Copy text={n.NetworkInterfaceId} /> },
        { h: 'Subnet ID', r: (n) => n.SubnetId },
        { h: 'VPC ID', r: (n) => n.VpcId },
        { h: 'Availability Zone', r: (n) => n.AvailabilityZone },
        { h: 'Security groups', r: (n) => (n.Groups || []).map((g: any) => g.GroupName).join(', ') },
        { h: 'Interface type', r: (n) => n.InterfaceType },
        { h: 'Description', r: (n) => n.Description || '-' },
        { h: 'Instance ID', r: (n) => n.Attachment?.InstanceId || '-' },
        { h: 'Status', r: (n) => <Status s={n.Status} /> },
        { h: 'Primary private IPv4', r: (n) => n.PrivateIpAddress },
        { h: 'Public IPv4', r: (n) => n.Association?.PublicIp || '-' },
      ]}
      create={{
        label: 'Create network interface',
        run: (reload) => ui.form({
          title: 'Create network interface',
          fields: [
            { k: 'desc', label: 'Description' },
            { k: 'subnet', label: 'Subnet', type: 'select', options: subnetOptions(), required: true },
            { k: 'ip', label: 'Private IPv4 address', help: 'Leave empty to auto-assign' },
            { k: 'sgs', label: 'Security group IDs', help: 'Comma separated, empty uses the VPC default group' },
          ],
          run: (v) => ec2('CreateNetworkInterface', {
            SubnetId: v.subnet, Description: v.desc || undefined, PrivateIpAddress: v.ip || undefined,
            Groups: v.sgs ? v.sgs.split(',').map((s: string) => s.trim()) : undefined,
          }),
        }).then((ok) => ok && reload()),
      }}
      actions={[
        {
          label: 'Attach',
          enabled: (s) => s.length === 1 && s[0].Status === 'available',
          run: ([n]) => ui.form({
            title: `Attach ${n.NetworkInterfaceId}`,
            submit: 'Attach',
            fields: [{ k: 'inst', label: 'Instance', type: 'select', required: true, options: instanceOptions(['running', 'stopped']) }, { k: 'idx', label: 'Device index', def: '1', type: 'number' }],
            run: (v) => ec2('AttachNetworkInterface', { NetworkInterfaceId: n.NetworkInterfaceId, InstanceId: v.inst, DeviceIndex: Number(v.idx) }),
          }).then((ok) => ok && 'Network interface attached'),
        },
        {
          label: 'Detach',
          enabled: (s) => s.length === 1 && !!s[0].Attachment && s[0].Attachment.DeviceIndex !== 0,
          run: async ([n]) => (await ec2('DetachNetworkInterface', { AttachmentId: n.Attachment.AttachmentId }), 'Network interface detached'),
        },
        {
          label: 'Change security groups',
          enabled: (s) => s.length === 1,
          run: ([n]) => ui.form({
            title: `Change security groups · ${n.NetworkInterfaceId}`,
            submit: 'Save',
            fields: [{ k: 'sgs', label: 'Security groups', type: 'multiselect', def: (n.Groups || []).map((g: any) => g.GroupId), options: sgOptions(n.VpcId) }],
            run: (v) => ec2('ModifyNetworkInterfaceAttribute', { NetworkInterfaceId: n.NetworkInterfaceId, Groups: v.sgs }),
          }).then((ok) => ok && 'Security groups updated'),
        },
        {
          label: 'Change source/dest check',
          enabled: (s) => s.length === 1,
          run: ([n]) => ui.form({
            title: `Source/destination check · ${n.NetworkInterfaceId}`,
            submit: 'Save',
            intro: 'Disable this on NAT instances and virtual appliances that forward traffic.',
            fields: [{ k: 'on', label: 'Enable source/destination check', type: 'checkbox', def: n.SourceDestCheck }],
            run: (v) => ec2('ModifyNetworkInterfaceAttribute', { NetworkInterfaceId: n.NetworkInterfaceId, SourceDestCheck: { Value: v.on } }),
          }).then((ok) => ok && 'Saved'),
        },
        deleteAction(ui, 'Delete network interface', (n: any) => n.NetworkInterfaceId, (n) => ec2('DeleteNetworkInterface', { NetworkInterfaceId: n.NetworkInterfaceId })),
      ]}
      detail={(n) => <Tabs tabs={[
        ['Details', <KV key="d" cols={4} items={[['ID', n.NetworkInterfaceId], ['Status', <Status s={n.Status} />], ['MAC', n.MacAddress], ['Private DNS', n.PrivateDnsName], ['Private IPs', (n.PrivateIpAddresses || []).map((p: any) => p.PrivateIpAddress).join(', ')], ['Source/dest check', String(n.SourceDestCheck)], ['Requester managed', String(n.RequesterManaged)], ['Owner', n.OwnerId]]} />],
        ['Tags', tagsTable(n.TagSet)],
      ]} />}
    />
  );
}
