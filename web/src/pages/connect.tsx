import React, { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { getJson, instancesFlat, nameOf } from '../api';
import { Container, KV, Status, Tabs, Alert } from '../ui';

function Term({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [gen, setGen] = useState(0);
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    setClosed(false);
    const term = new Terminal({ cursorBlink: true, fontSize: 13, fontFamily: 'Menlo, Monaco, monospace', theme: { background: '#0b1016', foreground: '#dedee3', cursor: '#75cfff', selectionBackground: '#295eff66' } });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(ref.current!);
    fit.fit();
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/terminal?instance=${id}`);
    ws.binaryType = 'arraybuffer';
    const resize = () => {
      fit.fit();
      if (ws.readyState === 1) ws.send(`\x00resize:${term.cols}x${term.rows}`);
    };
    ws.onopen = () => {
      resize();
      term.focus();
    };
    ws.onmessage = (e) => term.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data));
    ws.onclose = () => {
      term.write('\r\n\x1b[33m[session closed]\x1b[0m\r\n');
      setClosed(true);
    };
    const d = term.onData((x) => ws.readyState === 1 && ws.send(x));
    const ro = new ResizeObserver(resize);
    ro.observe(ref.current!);
    return () => {
      ro.disconnect();
      d.dispose();
      ws.close();
      term.dispose();
    };
  }, [id, gen]);
  return (
    <>
      <div className="term-wrap"><div ref={ref} style={{ height: '100%' }} /></div>
      {closed && <button className="btn" style={{ marginTop: 10 }} onClick={() => setGen((g) => g + 1)}>Reconnect</button>}
    </>
  );
}

function SshHelp({ id, keyName }: { id: string; keyName?: string }) {
  const [port, setPort] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    getJson(`/api/instance-ssh/${id}`).then((r) => setPort(r.port)).catch(() => setPort(null));
  }, [id]);
  const key = keyName || 'my-key';
  if (port === undefined) return <p className="muted">Looking up SSH port…</p>;
  if (port === null) return <Alert type="warn">No SSH port is published for this instance yet. Start the instance, or use EC2 Instance Connect.</Alert>;
  return (
    <>
      <p>Port 22 of this instance is published on <b>localhost:{port}</b>. Connect with the key pair you launched with:</p>
      <pre className="console">{`chmod 400 ${key}.pem\nssh -i ${key}.pem -p ${port} root@localhost`}</pre>
      {!keyName && <p className="muted">This instance was launched without a key pair. Use the EC2 Instance Connect tab instead.</p>}
    </>
  );
}

export function Connect() {
  const { id } = useParams();
  const nav = useNavigate();
  const [inst, setInst] = useState<any>(null);
  useEffect(() => void instancesFlat([{ Name: 'instance-id', Values: [id!] }]).then((r) => setInst(r[0] || false)), [id]);
  if (inst === null) return <p className="muted">Loading…</p>;
  if (!inst) return <Alert type="error">Instance {id} not found.</Alert>;
  const running = inst.State?.Name === 'running';
  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Connect to instance</h1><p className="muted">{id} {nameOf(inst) && `(${nameOf(inst)})`}</p></div>
        <button className="btn" onClick={() => nav('/ec2/instances')}>Back to instances</button>
      </div>
      <Tabs tabs={[
        ['EC2 Instance Connect', running ? <Term key="t" id={id!} /> : <Alert type="warn">The instance is <Status s={inst.State?.Name} />. Start it to connect.</Alert>],
        ['SSH client', (
          <Container key="s" title="SSH client">
            <KV cols={2} items={[['Public IP', inst.PublicIpAddress], ['Private IP', inst.PrivateIpAddress], ['Key pair', inst.KeyName || 'none'], ['Public DNS', inst.PublicDnsName]]} />
            <SshHelp id={id!} keyName={inst.KeyName} />
          </Container>
        )],
      ]} />
    </div>
  );
}
