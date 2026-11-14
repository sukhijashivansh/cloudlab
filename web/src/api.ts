export async function aws<T = any>(service: 'ec2' | 'elbv2' | 'network-firewall' | 'rds' | 'docdb', op: string, input: any = {}): Promise<T> {
  const r = await fetch('/api/call', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ service, op, input }),
  });
  const body = await r.json();
  if (!r.ok) throw new Error(`${body.error}: ${body.message}`);
  return body;
}

export const ec2 = <T = any>(op: string, input: any = {}) => aws<T>('ec2', op, input);
export const elb = <T = any>(op: string, input: any = {}) => aws<T>('elbv2', op, input);
export const nfw = <T = any>(op: string, input: any = {}) => aws<T>('network-firewall', op, input);
export const rds = <T = any>(op: string, input: any = {}) => aws<T>('rds', op, input);
export const docdb = <T = any>(op: string, input: any = {}) => aws<T>('docdb', op, input);

export const getJson = async (url: string) => (await fetch(url)).json();

export type Tag = { Key?: string; Value?: string };
export const nameOf = (x: { Tags?: Tag[] } | undefined) => x?.Tags?.find((t) => t.Key === 'Name')?.Value || '';
export const nameTags = (type: string, name?: string, extra: Tag[] = []) => {
  const tags = [...(name ? [{ Key: 'Name', Value: name }] : []), ...extra];
  return tags.length ? [{ ResourceType: type, Tags: tags }] : undefined;
};

export async function instancesFlat(filters?: any[]) {
  const r = await ec2('DescribeInstances', filters ? { Filters: filters } : {});
  return (r.Reservations || []).flatMap((x: any) => x.Instances || []);
}

export const fmtBytes = (n: number) => {
  if (!n) return '0 B';
  const u = ['B', 'KiB', 'MiB', 'GiB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
};

export const fmtDate = (d?: string | Date) => (d ? new Date(d).toLocaleString() : '-');
