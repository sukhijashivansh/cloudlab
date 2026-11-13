import { ec2, instancesFlat, nameOf } from './api';
import type { Option } from './ui';

// "Primary · details": the select shows the part before the first " · " on its own line.
const label = (id: string, name: string, extra = '') => [name || id, name ? id : '', extra].filter(Boolean).join(' · ');

export const vpcOptions = async (): Promise<Option[]> =>
  ((await ec2('DescribeVpcs')).Vpcs || []).map((v: any) => ({ value: v.VpcId, label: label(v.VpcId, nameOf(v), v.CidrBlock) }));

export const subnetOptions = (vpcId?: string) => async (): Promise<Option[]> =>
  ((await ec2('DescribeSubnets', vpcId ? { Filters: [{ Name: 'vpc-id', Values: [vpcId] }] } : {})).Subnets || []).map((s: any) => ({
    value: s.SubnetId,
    label: label(s.SubnetId, nameOf(s), `${s.CidrBlock} · ${s.AvailabilityZone}`),
  }));

export const sgOptions = (vpcId?: string) => async (): Promise<Option[]> =>
  ((await ec2('DescribeSecurityGroups', vpcId ? { Filters: [{ Name: 'vpc-id', Values: [vpcId] }] } : {})).SecurityGroups || []).map((g: any) => ({
    value: g.GroupId,
    label: label(g.GroupId, g.GroupName, vpcId ? '' : g.VpcId),
  }));

export const azOptions = async (): Promise<Option[]> =>
  ((await ec2('DescribeAvailabilityZones')).AvailabilityZones || []).map((z: any) => ({ value: z.ZoneName, label: z.ZoneName }));

export const instanceOptions = (states = ['running', 'stopped', 'pending']) => async (): Promise<Option[]> =>
  (await instancesFlat([{ Name: 'instance-state-name', Values: states }])).map((i: any) => ({
    value: i.InstanceId,
    label: label(i.InstanceId, nameOf(i), `${i.State?.Name} · ${i.PrivateIpAddress || ''}`),
  }));

export const eipOptions = (onlyFree = false) => async (): Promise<Option[]> =>
  ((await ec2('DescribeAddresses')).Addresses || [])
    .filter((a: any) => !onlyFree || !a.AssociationId)
    .map((a: any) => ({ value: a.AllocationId, label: label(a.AllocationId, nameOf(a), a.PublicIp) }));

export const keyOptions = async (): Promise<Option[]> =>
  ((await ec2('DescribeKeyPairs')).KeyPairs || []).map((k: any) => ({ value: k.KeyName, label: k.KeyName }));

/** Splits "10.0.0.0/16" into n subnets of the given prefix length. */
export function carve(cidr: string, newPrefix: number, count: number, skip = 0): string[] {
  const [ip, p] = cidr.split('/');
  const base = ip.split('.').reduce((a, o) => a * 256 + Number(o), 0) >>> 0;
  const size = 2 ** (32 - newPrefix);
  const out: string[] = [];
  for (let i = skip; i < skip + count; i++) {
    const n = base + i * size;
    if (n + size > base + 2 ** (32 - Number(p))) break;
    out.push(`${[24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.')}/${newPrefix}`);
  }
  return out;
}
