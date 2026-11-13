import React from 'react';
import { nfw } from '../api';
import { ControlPlaneNote, deleteAction } from '../common';
import { subnetOptions, vpcOptions } from '../options';
import { Copy, KV, ResourcePage, SimpleTable, Status, Tabs, useUI } from '../ui';

const policyOptions = async () => ((await nfw('ListFirewallPolicies')).FirewallPolicies || []).map((p: any) => ({ value: p.Arn, label: p.Name }));
const ruleGroupOptions = (type?: string) => async () => {
  const groups = (await nfw('ListRuleGroups', type ? { Type: type } : {})).RuleGroups || [];
  return groups.map((g: any) => ({ value: g.Arn, label: g.Name }));
};

export function Firewalls() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Firewalls"
      desc="AWS Network Firewall: managed, stateful network inspection deployed into dedicated firewall subnets."
      load={async () => {
        const list = (await nfw('ListFirewalls')).Firewalls || [];
        return Promise.all(list.map((f: any) => nfw('DescribeFirewall', { FirewallArn: f.FirewallArn })));
      }}
      rowKey={(d) => d.Firewall.FirewallArn}
      cols={[
        { h: 'Name', r: (d) => d.Firewall.FirewallName },
        { h: 'Firewall status', r: (d) => <Status s={d.FirewallStatus?.Status} /> },
        { h: 'Configuration sync', r: (d) => d.FirewallStatus?.ConfigurationSyncStateSummary || '-' },
        { h: 'Firewall policy', r: (d) => d.Firewall.FirewallPolicyArn?.split('/').pop() },
        { h: 'VPC', r: (d) => d.Firewall.VpcId },
        { h: 'Subnets', r: (d) => (d.Firewall.SubnetMappings || []).map((s: any) => s.SubnetId).join(', ') },
      ]}
      create={{
        label: 'Create firewall',
        run: (reload) => ui.form({
          title: 'Create firewall',
          intro: 'Put the firewall endpoint in its own subnet per AZ, then route traffic through the endpoint from your route tables.',
          fields: [
            { k: 'name', label: 'Name', required: true, placeholder: 'egress-firewall' },
            { k: 'vpc', label: 'VPC', type: 'select', options: vpcOptions, required: true },
            { k: 'subnets', label: 'Firewall subnets (one per AZ)', type: 'multiselect', required: true, options: subnetOptions() },
            { k: 'policy', label: 'Firewall policy', type: 'select', options: policyOptions, required: true, help: 'Create a policy first under Firewall policies.' },
            { k: 'protect', label: 'Delete protection', type: 'checkbox' },
          ],
          run: (v) => nfw('CreateFirewall', { FirewallName: v.name, VpcId: v.vpc, SubnetMappings: v.subnets.map((s: string) => ({ SubnetId: s })), FirewallPolicyArn: v.policy, DeleteProtection: v.protect }),
        }).then((ok) => ok && reload()),
      }}
      actions={[
        {
          label: 'Change firewall policy',
          enabled: (s) => s.length === 1,
          run: ([d]) => ui.form({
            title: `Change policy · ${d.Firewall.FirewallName}`,
            submit: 'Save',
            fields: [{ k: 'policy', label: 'Firewall policy', type: 'select', options: policyOptions, def: d.Firewall.FirewallPolicyArn, required: true }],
            run: (v) => nfw('AssociateFirewallPolicy', { FirewallArn: d.Firewall.FirewallArn, FirewallPolicyArn: v.policy, UpdateToken: d.UpdateToken }),
          }).then((ok) => ok && 'Policy associated'),
        },
        {
          label: 'Add subnets',
          enabled: (s) => s.length === 1,
          run: ([d]) => ui.form({
            title: `Add subnets · ${d.Firewall.FirewallName}`,
            submit: 'Add',
            fields: [{ k: 'subnets', label: 'Subnets', type: 'multiselect', options: subnetOptions(d.Firewall.VpcId), required: true }],
            run: (v) => nfw('AssociateSubnets', { FirewallArn: d.Firewall.FirewallArn, SubnetMappings: v.subnets.map((s: string) => ({ SubnetId: s })), UpdateToken: d.UpdateToken }),
          }).then((ok) => ok && 'Subnets associated'),
        },
        deleteAction(ui, 'Delete firewall', (d: any) => d.Firewall.FirewallName, (d) => nfw('DeleteFirewall', { FirewallArn: d.Firewall.FirewallArn })),
      ]}
      detailTitle={(d) => d.Firewall.FirewallName}
      detail={(d) => (
        <>
          <ControlPlaneNote what="Firewall policies and rules" />
          <Tabs tabs={[
            ['Details', <KV key="d" cols={3} items={[['ARN', <Copy text={d.Firewall.FirewallArn} />], ['Status', <Status s={d.FirewallStatus?.Status} />], ['VPC', d.Firewall.VpcId], ['Policy', d.Firewall.FirewallPolicyArn], ['Delete protection', String(d.Firewall.DeleteProtection)], ['Subnet change protection', String(d.Firewall.SubnetChangeProtection)]]} />],
            ['Firewall endpoints', <SimpleTable key="e" rows={Object.entries(d.FirewallStatus?.SyncStates || {})} cols={[
              ['Availability Zone', ([az]: any) => az], ['Subnet', ([, s]: any) => s.Attachment?.SubnetId], ['Endpoint ID', ([, s]: any) => <Copy text={s.Attachment?.EndpointId} />], ['Status', ([, s]: any) => <Status s={s.Attachment?.Status} />],
            ]} empty="No endpoints yet" />],
          ]} />
        </>
      )}
    />
  );
}

export function Policies() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Firewall policies"
      load={async () => {
        const list = (await nfw('ListFirewallPolicies')).FirewallPolicies || [];
        return Promise.all(list.map((p: any) => nfw('DescribeFirewallPolicy', { FirewallPolicyArn: p.Arn })));
      }}
      rowKey={(p) => p.FirewallPolicyResponse.FirewallPolicyArn}
      cols={[
        { h: 'Name', r: (p) => p.FirewallPolicyResponse.FirewallPolicyName },
        { h: 'Status', r: (p) => <Status s={p.FirewallPolicyResponse.FirewallPolicyStatus} /> },
        { h: 'Stateless default actions', r: (p) => (p.FirewallPolicy?.StatelessDefaultActions || []).join(', ') },
        { h: 'Stateful rule groups', r: (p) => (p.FirewallPolicy?.StatefulRuleGroupReferences || []).length },
        { h: 'Stateless rule groups', r: (p) => (p.FirewallPolicy?.StatelessRuleGroupReferences || []).length },
        { h: 'Associated firewalls', r: (p) => p.FirewallPolicyResponse.NumberOfAssociations ?? '-' },
      ]}
      create={{
        label: 'Create firewall policy',
        run: (reload) => ui.form({
          title: 'Create firewall policy',
          fields: [
            { k: 'name', label: 'Name', required: true, placeholder: 'egress-policy' },
            { k: 'desc', label: 'Description' },
            { k: 'sdef', label: 'Stateless default action (full packets)', type: 'select', def: 'aws:forward_to_sfe', options: [{ value: 'aws:forward_to_sfe', label: 'Forward to stateful rule groups' }, { value: 'aws:pass', label: 'Pass' }, { value: 'aws:drop', label: 'Drop' }] },
            { k: 'stateful', label: 'Stateful rule groups', type: 'multiselect', options: ruleGroupOptions('STATEFUL') },
            { k: 'stateless', label: 'Stateless rule groups', type: 'multiselect', options: ruleGroupOptions('STATELESS') },
          ],
          run: (v) => nfw('CreateFirewallPolicy', {
            FirewallPolicyName: v.name, Description: v.desc || undefined,
            FirewallPolicy: {
              StatelessDefaultActions: [v.sdef], StatelessFragmentDefaultActions: [v.sdef],
              StatefulRuleGroupReferences: v.stateful.map((a: string) => ({ ResourceArn: a })),
              StatelessRuleGroupReferences: v.stateless.map((a: string, i: number) => ({ ResourceArn: a, Priority: (i + 1) * 10 })),
            },
          }),
        }).then((ok) => ok && reload()),
      }}
      actions={[deleteAction(ui, 'Delete firewall policy', (p: any) => p.FirewallPolicyResponse.FirewallPolicyName, (p) => nfw('DeleteFirewallPolicy', { FirewallPolicyArn: p.FirewallPolicyResponse.FirewallPolicyArn }))]}
      detailTitle={(p) => p.FirewallPolicyResponse.FirewallPolicyName}
      detail={(p) => <pre className="console">{JSON.stringify(p.FirewallPolicy, null, 2)}</pre>}
    />
  );
}

export function RuleGroups() {
  const ui = useUI();
  return (
    <ResourcePage<any>
      title="Network Firewall rule groups"
      load={async () => {
        const list = (await nfw('ListRuleGroups')).RuleGroups || [];
        return Promise.all(list.map((g: any) => nfw('DescribeRuleGroup', { RuleGroupArn: g.Arn })));
      }}
      rowKey={(g) => g.RuleGroupResponse.RuleGroupArn}
      cols={[
        { h: 'Name', r: (g) => g.RuleGroupResponse.RuleGroupName },
        { h: 'Type', r: (g) => g.RuleGroupResponse.Type },
        { h: 'Capacity', r: (g) => g.RuleGroupResponse.Capacity },
        { h: 'Status', r: (g) => <Status s={g.RuleGroupResponse.RuleGroupStatus} /> },
        { h: 'Description', r: (g) => g.RuleGroupResponse.Description || '-' },
      ]}
      create={{
        label: 'Create rule group',
        run: (reload) => ui.form({
          title: 'Create Network Firewall rule group',
          fields: [
            { k: 'kind', label: 'Rule group format', type: 'select', def: 'domain', options: [
              { value: 'domain', label: 'Stateful · Domain list' },
              { value: 'suricata', label: 'Stateful · Suricata compatible rule string' },
              { value: 'stateless', label: 'Stateless · 5-tuple rule' },
            ] },
            { k: 'name', label: 'Name', required: true },
            { k: 'capacity', label: 'Capacity', type: 'number', def: '100' },
            { k: 'domains', label: 'Domain names', type: 'textarea', def: '.example.com\nwww.github.com', help: 'One per line. A leading dot matches subdomains.', show: (v) => v.kind === 'domain' },
            { k: 'listType', label: 'Action', type: 'select', def: 'ALLOWLIST', options: [{ value: 'ALLOWLIST', label: 'Allow' }, { value: 'DENYLIST', label: 'Deny' }], show: (v) => v.kind === 'domain' },
            { k: 'rules', label: 'Suricata rules', type: 'textarea', def: 'drop tcp $HOME_NET any -> $EXTERNAL_NET 23 (msg:"Block telnet"; sid:1000001; rev:1;)', show: (v) => v.kind === 'suricata' },
            { k: 'src', label: 'Source CIDR', def: '0.0.0.0/0', show: (v) => v.kind === 'stateless' },
            { k: 'dst', label: 'Destination CIDR', def: '0.0.0.0/0', show: (v) => v.kind === 'stateless' },
            { k: 'proto', label: 'Protocol', type: 'select', def: '6', options: [{ value: '6', label: 'TCP' }, { value: '17', label: 'UDP' }, { value: '1', label: 'ICMP' }], show: (v) => v.kind === 'stateless' },
            { k: 'dport', label: 'Destination port', def: '22', show: (v) => v.kind === 'stateless' },
            { k: 'action', label: 'Action', type: 'select', def: 'aws:drop', options: ['aws:drop', 'aws:pass', 'aws:forward_to_sfe'].map((x) => ({ value: x, label: x })), show: (v) => v.kind === 'stateless' },
          ],
          run: (v) => {
            let RulesSource: any;
            if (v.kind === 'domain') RulesSource = { RulesSourceList: { Targets: v.domains.split('\n').map((s: string) => s.trim()).filter(Boolean), TargetTypes: ['TLS_SNI', 'HTTP_HOST'], GeneratedRulesType: v.listType } };
            else if (v.kind === 'suricata') RulesSource = { RulesString: v.rules };
            else RulesSource = { StatelessRulesAndCustomActions: { StatelessRules: [{ Priority: 10, RuleDefinition: { Actions: [v.action], MatchAttributes: {
              Sources: [{ AddressDefinition: v.src }], Destinations: [{ AddressDefinition: v.dst }], Protocols: [Number(v.proto)],
              DestinationPorts: v.proto === '1' ? undefined : [{ FromPort: Number(v.dport), ToPort: Number(v.dport) }],
            } } }] } };
            return nfw('CreateRuleGroup', { RuleGroupName: v.name, Type: v.kind === 'stateless' ? 'STATELESS' : 'STATEFUL', Capacity: Number(v.capacity) || 100, RuleGroup: { RulesSource } });
          },
        }).then((ok) => ok && reload()),
      }}
      actions={[deleteAction(ui, 'Delete rule group', (g: any) => g.RuleGroupResponse.RuleGroupName, (g) => nfw('DeleteRuleGroup', { RuleGroupArn: g.RuleGroupResponse.RuleGroupArn }))]}
      detailTitle={(g) => g.RuleGroupResponse.RuleGroupName}
      detail={(g) => <pre className="console">{JSON.stringify(g.RuleGroup, null, 2)}</pre>}
    />
  );
}
