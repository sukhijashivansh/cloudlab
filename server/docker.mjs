import Docker from 'dockerode';

export const docker = new Docker({ socketPath: process.env.DOCKER_SOCK || '/var/run/docker.sock' });

export async function findInstanceContainer(instanceId) {
  if (!/^i-[0-9a-f]+$/.test(instanceId || '')) return null;
  const list = await docker.listContainers({ all: true, filters: { label: [`io.cloudlab.resource-id=${instanceId}`] } });
  return list[0] || null;
}

export async function findVpcNetwork(vpcId) {
  const nets = await docker.listNetworks({ filters: { label: [`cloudlab_vpc_id=${vpcId}`] } });
  return nets[0] || null;
}

export async function ensureImage(ref) {
  try {
    await docker.getImage(ref).inspect();
  } catch {
    await new Promise((resolve, reject) =>
      docker.pull(ref, (err, stream) => (err ? reject(err) : docker.modem.followProgress(stream, (e) => (e ? reject(e) : resolve())))),
    );
  }
}
