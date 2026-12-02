// Catálogo de componentes: o que aparece na barra lateral e
// quais campos cada tipo de ícone tem no painel de configuração.
// Para criar um novo tipo, basta adicionar um item em KINDS e no SIDEBAR.
import {
  Server, Monitor, Cpu, Container, Ship, Router, ShieldCheck, Split, Cloud,
  Webhook, Boxes, Globe, ArrowRightLeft, Zap, Database, Waves, Layers, Warehouse,
  HardDrive, Workflow, Code, User, Smartphone, Terminal, GitBranch, RadioTower, CalendarClock, FolderArchive,
} from 'lucide-react';

const ENV = { key: 'env', label: 'Ambiente', type: 'select', options: ['', 'Produção', 'Homologação', 'Desenvolvimento', 'Teste'] };
const IP = { key: 'ip', label: 'IP / Host', placeholder: '192.168.0.10' };
const PORT = { key: 'port', label: 'Porta', type: 'number', placeholder: '8080' };
const URL_F = { key: 'url', label: 'URL', placeholder: 'https://api.empresa.com' };
const HOST = { key: 'host', label: 'Host', placeholder: 'db.empresa.local' };

export const KINDS = {
  // ---------------- Infraestrutura ----------------
  server: {
    name: 'Servidor', icon: Server, color: '#3b82f6',
    fields: [
      { key: 'os', label: 'Sistema operacional', type: 'select', options: ['', 'Ubuntu Server', 'Debian', 'RHEL', 'Rocky Linux', 'Oracle Linux', 'SUSE', 'Windows Server 2019', 'Windows Server 2022', 'Windows Server 2025', 'Outro'] },
      IP, { key: 'hostname', label: 'Hostname', placeholder: 'srv-app-01' },
      { key: 'cpu', label: 'vCPU', type: 'number' }, { key: 'ram', label: 'RAM (GB)', type: 'number' }, ENV,
    ],
    subtitle: (d) => [d.os, d.ip].filter(Boolean).join(' · '),
  },
  machine: {
    name: 'Máquina / Estação', icon: Monitor, color: '#0ea5e9',
    fields: [
      { key: 'os', label: 'Sistema operacional', type: 'select', options: ['', 'Windows 10', 'Windows 11', 'macOS', 'Ubuntu Desktop', 'Fedora', 'Outro'] },
      IP, { key: 'hostname', label: 'Hostname' }, { key: 'owner', label: 'Usuário responsável' },
    ],
    subtitle: (d) => [d.os, d.ip].filter(Boolean).join(' · '),
  },
  vm: {
    name: 'Máquina Virtual', icon: Cpu, color: '#6366f1',
    fields: [
      { key: 'hypervisor', label: 'Plataforma', type: 'select', options: ['', 'VMware', 'Hyper-V', 'Proxmox', 'KVM', 'AWS EC2', 'Azure VM', 'GCP Compute Engine'] },
      { key: 'os', label: 'Sistema operacional' }, IP, { key: 'size', label: 'Tamanho / Flavor', placeholder: 't3.medium' }, ENV,
    ],
    subtitle: (d) => [d.hypervisor, d.ip].filter(Boolean).join(' · '),
  },
  container: {
    name: 'Container Docker', icon: Container, color: '#2496ed',
    fields: [{ key: 'image', label: 'Imagem', placeholder: 'nginx:1.27' }, IP, PORT, URL_F],
    subtitle: (d) => d.image || '',
  },
  kubernetes: {
    name: 'Kubernetes', icon: Ship, color: '#326ce5',
    fields: [{ key: 'cluster', label: 'Cluster' }, { key: 'namespace', label: 'Namespace' },
      { key: 'distro', label: 'Distribuição', type: 'select', options: ['', 'AKS', 'EKS', 'GKE', 'OpenShift', 'Rancher', 'k3s', 'Vanilla'] }, URL_F],
    subtitle: (d) => [d.distro, d.namespace].filter(Boolean).join(' · '),
  },
  router: {
    name: 'Rede / Roteador', icon: Router, color: '#64748b',
    fields: [IP, { key: 'vlan', label: 'VLAN / Sub-rede', placeholder: '10.0.1.0/24' }, { key: 'vendor', label: 'Fabricante' }],
    subtitle: (d) => d.ip || d.vlan || '',
  },
  firewall: {
    name: 'Firewall', icon: ShieldCheck, color: '#ef4444',
    fields: [IP, { key: 'vendor', label: 'Fabricante', type: 'select', options: ['', 'Fortinet', 'Palo Alto', 'pfSense', 'Check Point', 'Cisco ASA', 'Sophos', 'Cloud (NSG / SG)'] }],
    subtitle: (d) => [d.vendor, d.ip].filter(Boolean).join(' · '),
  },
  loadbalancer: {
    name: 'Load Balancer', icon: Split, color: '#14b8a6',
    fields: [IP, URL_F, { key: 'tech', label: 'Tecnologia', type: 'select', options: ['', 'NGINX', 'HAProxy', 'F5', 'AWS ALB/NLB', 'Azure App Gateway', 'Traefik'] }],
    subtitle: (d) => d.tech || d.ip || '',
  },
  cloud: {
    name: 'Nuvem', icon: Cloud, color: '#f59e0b',
    fields: [{ key: 'provider', label: 'Provedor', type: 'select', options: ['', 'AWS', 'Azure', 'Google Cloud', 'Oracle Cloud', 'IBM Cloud'] },
      { key: 'region', label: 'Região', placeholder: 'sa-east-1' }, { key: 'account', label: 'Conta / Subscription' }],
    subtitle: (d) => [d.provider, d.region].filter(Boolean).join(' · '),
  },

  // ---------------- Aplicação ----------------
  api: {
    name: 'API', icon: Webhook, color: '#8b5cf6',
    fields: [URL_F, { key: 'healthPath', label: 'Endpoint de health', placeholder: '/health' },
      { key: 'style', label: 'Tipo', type: 'select', options: ['', 'REST', 'GraphQL', 'gRPC', 'SOAP', 'WebSocket'] },
      { key: 'auth', label: 'Autenticação', type: 'select', options: ['', 'Nenhuma', 'API Key', 'OAuth2', 'JWT', 'Basic', 'mTLS'] },
      { key: 'version', label: 'Versão', placeholder: 'v1' }, ENV],
    subtitle: (d) => d.url || d.style || '',
  },
  service: {
    name: 'Serviço / Microsserviço', icon: Boxes, color: '#a855f7',
    fields: [URL_F, IP, PORT, { key: 'language', label: 'Linguagem' }, { key: 'repo', label: 'Repositório' }, ENV],
    subtitle: (d) => d.url || [d.ip, d.port].filter(Boolean).join(':'),
  },
  web: {
    name: 'Aplicação Web / Site', icon: Globe, color: '#06b6d4',
    fields: [URL_F, { key: 'healthPath', label: 'Endpoint de health', placeholder: '/' }, { key: 'framework', label: 'Framework' }, ENV],
    subtitle: (d) => d.url || '',
  },
  webhook: {
    name: 'Webhook', icon: RadioTower, color: '#0891b2', fields: [],
    subtitle: (d) => (d.enabled === false ? 'desativado' : 'recebe chamadas e inicia o fluxo'),
  },
  queue: {
    name: 'Fila / Mensageria', icon: ArrowRightLeft, color: '#f97316',
    fields: [{ key: 'tech', label: 'Tecnologia', type: 'select', options: ['', 'Kafka', 'RabbitMQ', 'AWS SQS', 'Azure Service Bus', 'Azure Event Hubs', 'Google Pub/Sub', 'Redis Streams'] },
      HOST, PORT, { key: 'topic', label: 'Tópico / Fila' }],
    subtitle: (d) => [d.tech, d.topic].filter(Boolean).join(' · '),
  },
  function: {
    name: 'Função Serverless', icon: Zap, color: '#eab308',
    fields: [{ key: 'provider', label: 'Plataforma', type: 'select', options: ['', 'AWS Lambda', 'Azure Functions', 'Google Cloud Functions', 'Cloudflare Workers'] },
      { key: 'runtime', label: 'Runtime', placeholder: 'python3.12' }, URL_F],
    subtitle: (d) => [d.provider, d.runtime].filter(Boolean).join(' · '),
  },

  // ---------------- Dados ----------------
  database: {
    name: 'Banco de Dados', icon: Database, color: '#10b981',
    fields: [{ key: 'engine', label: 'Engine', type: 'select', options: ['', 'PostgreSQL', 'MySQL', 'MariaDB', 'SQL Server', 'Oracle', 'MongoDB', 'Redis', 'Cassandra', 'Elasticsearch', 'SQLite', 'DynamoDB', 'Cosmos DB'] },
      HOST, PORT, { key: 'dbName', label: 'Database / Schema' },
      { key: 'dbUser', label: 'Usuário', placeholder: 'postgres' },
      { key: 'dbPassword', label: 'Senha', type: 'password', placeholder: 'ou {{env.PG_SENHA}}' },
      { key: 'dbSsl', label: 'SSL', type: 'select', options: ['', 'Obrigatório', 'Obrigatório (sem validar certificado)'] },
      { key: 'version', label: 'Versão' }, ENV],
    subtitle: (d) => [d.engine, d.host].filter(Boolean).join(' · '),
  },
  datalake: {
    name: 'Data Lake', icon: Waves, color: '#0891b2',
    fields: [{ key: 'provider', label: 'Armazenamento', type: 'select', options: ['', 'ADLS Gen2', 'AWS S3', 'Google Cloud Storage', 'OneLake', 'HDFS', 'MinIO'] },
      { key: 'bucket', label: 'Container / Bucket' },
      { key: 'layer', label: 'Camada', type: 'select', options: ['', 'Raw / Landing', 'Bronze', 'Silver', 'Gold'] },
      { key: 'format', label: 'Formato', type: 'select', options: ['', 'Delta', 'Parquet', 'Iceberg', 'Hudi', 'CSV', 'JSON', 'Avro'] }, URL_F],
    subtitle: (d) => [d.provider, d.layer].filter(Boolean).join(' · '),
  },
  databricks: {
    name: 'Databricks', icon: Layers, color: '#ff3621',
    fields: [{ key: 'url', label: 'Workspace URL', placeholder: 'https://adb-123.azuredatabricks.net' },
      { key: 'cloud', label: 'Nuvem', type: 'select', options: ['', 'Azure', 'AWS', 'GCP'] },
      { key: 'computeType', label: 'Compute', type: 'select', options: ['', 'All-purpose cluster', 'Job cluster', 'SQL Warehouse', 'Serverless'] },
      { key: 'cluster', label: 'Cluster / Warehouse' }, { key: 'runtime', label: 'Runtime', placeholder: '15.4 LTS' },
      { key: 'catalog', label: 'Catálogo (Unity Catalog)' }],
    subtitle: (d) => [d.computeType, d.runtime].filter(Boolean).join(' · '),
  },
  warehouse: {
    name: 'Data Warehouse', icon: Warehouse, color: '#29b5e8',
    fields: [{ key: 'tech', label: 'Tecnologia', type: 'select', options: ['', 'Snowflake', 'BigQuery', 'Redshift', 'Synapse', 'Microsoft Fabric', 'ClickHouse', 'Teradata'] }, URL_F, { key: 'dbName', label: 'Database' }],
    subtitle: (d) => d.tech || '',
  },
  // Armazenamento: mesmo painel do Repositório (tipo, caminho local/nuvem, de qual nó vêm os arquivos)
  storage: {
    name: 'Armazenamento', icon: HardDrive, color: '#78716c',
    fields: [{ key: 'capacity', label: 'Capacidade' }],
    subtitle: (d) => [STORAGE_TECH_SHORT[d.tech] || d.tech, shortPath(d.folder) || (d.folder ? '' : 'informe o caminho')].filter(Boolean).join(' · '),
  },
  // Repositório: guarda os arquivos exportados pelo nó anterior (ex.: Python → equipe.txt) e lista para baixar.
  // Campos configurados no painel próprio (pasta, copiar/mover, retenção).
  repository: {
    name: 'Repositório de arquivos', icon: FolderArchive, color: '#b45309', fields: [],
    subtitle: (d) => (shortPath(d.folder) || 'repositorio/' + (d.label || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-'))
      + (d.source === 'none' || d.mode === 'list' ? ' · só lista' : d.mode === 'move' ? ' · move' : ''),
  },
  pipeline: {
    name: 'Pipeline / ETL', icon: Workflow, color: '#d946ef',
    fields: [{ key: 'tool', label: 'Ferramenta', type: 'select', options: ['', 'Airflow', 'Azure Data Factory', 'AWS Glue', 'dbt', 'NiFi', 'Fivetran', 'Airbyte', 'Databricks Workflows'] },
      { key: 'schedule', label: 'Agendamento', placeholder: '0 3 * * *' }, URL_F],
    subtitle: (d) => [d.tool, d.schedule].filter(Boolean).join(' · '),
  },

  // ---------------- Código ----------------
  language: {
    name: 'Linguagem', icon: Code, color: '#334155',
    fields: [{ key: 'language', label: 'Linguagem', type: 'select', options: ['Python', 'Java', 'JavaScript', 'TypeScript', 'Node.js', 'Go', 'C#', 'C++', 'Rust', 'Scala', 'Kotlin', 'PHP', 'Ruby', 'R', 'SQL', 'Shell'] },
      { key: 'version', label: 'Versão' }, { key: 'framework', label: 'Framework', placeholder: 'FastAPI, Spring...' }, { key: 'repo', label: 'Repositório' }],
    subtitle: (d) => [d.language, d.version].filter(Boolean).join(' '),
  },
  script: {
    name: 'Script / Job', icon: Terminal, color: '#475569',
    fields: [{ key: 'language', label: 'Linguagem' }, { key: 'schedule', label: 'Agendamento' }, { key: 'path', label: 'Caminho' }],
    subtitle: (d) => d.language || '',
  },

  // ---------------- Lógica ----------------
  // Condição (SE): elemento que só aparece no "Executar fluxo" quando a regra é verdadeira.
  // É um nó especial (type 'condition'), configurado no painel próprio.
  condition: {
    name: 'Condição (SE)', icon: GitBranch, color: '#7c3aed', fields: [],
    subtitle: () => 'só aparece no Executar fluxo',
  },

  schedule: {
    name: 'Agendador', icon: CalendarClock, color: '#0ea5e9', fields: [],
    subtitle: (d) => (d.enabled ? 'agendado' : 'pausado'),
  },

  // ---------------- Pessoas ----------------
  user: {
    name: 'Usuário', icon: User, color: '#0f766e',
    fields: [{ key: 'role', label: 'Perfil / Equipe' }],
    subtitle: (d) => d.role || '',
  },
  mobile: {
    name: 'App Mobile', icon: Smartphone, color: '#db2777',
    fields: [{ key: 'platform', label: 'Plataforma', type: 'select', options: ['', 'Android', 'iOS', 'Android + iOS'] }, { key: 'framework', label: 'Framework' }],
    subtitle: (d) => d.platform || '',
  },
};

// Cor por linguagem (aplicada quando kind = language)
export const LANGUAGE_COLORS = {
  Python: '#3776ab', Java: '#e76f00', JavaScript: '#d4b106', TypeScript: '#3178c6', 'Node.js': '#5fa04e',
  Go: '#00add8', 'C#': '#68217a', 'C++': '#00599c', Rust: '#b7410e', Scala: '#dc322f', Kotlin: '#7f52ff',
  PHP: '#777bb4', Ruby: '#cc342d', R: '#276dc3', SQL: '#336791', Shell: '#4eaa25',
};

export const LANGUAGE_ABBR = {
  Python: 'Py', Java: 'Jv', JavaScript: 'JS', TypeScript: 'TS', 'Node.js': 'JS', Go: 'Go', 'C#': 'C#', 'C++': 'C++',
  Rust: 'Rs', Scala: 'Sc', Kotlin: 'Kt', PHP: 'php', Ruby: 'Rb', R: 'R', SQL: 'SQL', Shell: '$_',
};

// Itens da barra lateral (podem ter valores pré-preenchidos via "defaults")
export const SIDEBAR = [
  { title: 'Infraestrutura', items: [
    { kind: 'server' }, { kind: 'machine' }, { kind: 'vm' }, { kind: 'container' }, { kind: 'kubernetes' },
    { kind: 'router' }, { kind: 'firewall' }, { kind: 'loadbalancer' }, { kind: 'cloud' },
  ] },
  { title: 'Aplicações & APIs', items: [
    { kind: 'api' }, { kind: 'webhook' }, { kind: 'service' }, { kind: 'web' }, { kind: 'queue' }, { kind: 'function' },
  ] },
  { title: 'Dados', items: [
    { kind: 'database' },
    { kind: 'database', label: 'PostgreSQL', defaults: { engine: 'PostgreSQL', port: 5432 } },
    { kind: 'database', label: 'SQL Server', defaults: { engine: 'SQL Server', port: 1433 } },
    { kind: 'database', label: 'MongoDB', defaults: { engine: 'MongoDB', port: 27017 } },
    { kind: 'database', label: 'Redis', defaults: { engine: 'Redis', port: 6379 } },
    { kind: 'repository' }, { kind: 'datalake' }, { kind: 'databricks' }, { kind: 'warehouse' }, { kind: 'pipeline' }, { kind: 'storage' },
  ] },
  { title: 'Linguagens', items: ['Python', 'JavaScript', 'Java', 'Node.js', 'TypeScript', 'Go', 'C#', 'Scala', 'SQL', 'Rust']
      .map((lang) => ({ kind: 'language', label: lang, defaults: { language: lang } }))
      .concat([{ kind: 'script' }]) },
  { title: 'Lógica', items: [{ kind: 'schedule' }, { kind: 'condition' }] },
  { title: 'Pessoas & Clientes', items: [{ kind: 'user' }, { kind: 'mobile' }] },
];

export function colorFor(kind, data = {}) {
  if (kind === 'language' && LANGUAGE_COLORS[data.language]) return LANGUAGE_COLORS[data.language];
  return KINDS[kind]?.color || '#64748b';
}

// Nós que executam algo: Python (código) e PostgreSQL (query)
export const isPython = (d = {}) => ['language', 'script'].includes(d.kind) && (d.language || '').toLowerCase().startsWith('python');
export const isPostgres = (d = {}) => d.kind === 'database' && ['postgresql', 'postgres'].includes((d.engine || '').toLowerCase());
export const isJavaScript = (d = {}) => ['language', 'script'].includes(d.kind) && ['javascript', 'node.js', 'nodejs', 'node', 'js'].includes((d.language || '').trim().toLowerCase());
export const isCode = (d) => isPython(d) || isJavaScript(d);
// Repositório / Armazenamento
export const STORAGE_TECHS = [
  ['Pasta local', 'Pasta local (C:\\…)', 'local'], ['File Share (SMB/NFS)', 'Pasta de rede (SMB / NFS)', 'local'],
  ['NAS', 'NAS', 'local'], ['SAN', 'SAN', 'local'], ['Backup', 'Backup', 'local'],
  ['Azure Blob Storage', 'Azure Blob Storage', 'azure'], ['AWS S3', 'AWS S3', 's3'],
  ['S3 compatível (GCS, MinIO, R2)', 'S3 compatível (Google Cloud Storage, MinIO, R2)', 's3'],
];
const STORAGE_TECH_SHORT = { 'Azure Blob Storage': 'Azure Blob', 'Blob Storage': 'Azure Blob', 'File Share (SMB/NFS)': 'Rede', 'S3 compatível (GCS, MinIO, R2)': 'S3' };
export const storageBackend = (d = {}) => {
  const f = (d.folder || '').trim().toLowerCase();
  if (f.startsWith('s3://') || f.startsWith('gs://')) return 's3';
  if (f.includes('.blob.core.windows.net')) return 'azure';
  return { 'Azure Blob Storage': 'azure', 'Blob Storage': 'azure', 'AWS S3': 's3', S3: 's3', 'S3 compatível (GCS, MinIO, R2)': 's3' }[d.tech] || 'local';
};
function shortPath(p) {
  if (!p) return '';
  const clean = p.split('?')[0].replace(/^https?:\/\/([^.]+)\.blob\.core\.windows\.net\//, '$1/');
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return (parts.length > 2 ? '…/' : '') + parts.slice(-2).join('/');
}
export const isStore = (d = {}) => d.kind === 'repository' || d.kind === 'storage';
// executável no fluxo: Repositório sempre; Armazenamento quando tem caminho
export const isRepository = (d = {}) => d.kind === 'repository' || (d.kind === 'storage' && !!(d.folder || '').trim());
export const isRunnable = (d) => isCode(d) || isPostgres(d) || isRepository(d);

// Sugere o tipo de teste ao conectar, conforme o destino
export const TRIGGER_KINDS = ['webhook', 'schedule'];

export function suggestCheck(kind, data = {}, sourceKind = '') {
  // ligação saindo de um gatilho (Webhook / Agendador) só indica a ordem: sem teste
  if (TRIGGER_KINDS.includes(sourceKind) || TRIGGER_KINDS.includes(kind)) return 'none';
  if (isCode({ ...data, kind }) || isRepository({ ...data, kind })) return 'run';
  if (['api', 'web', 'service', 'function', 'databricks', 'warehouse', 'kubernetes', 'pipeline'].includes(kind)) return 'http';
  if (['database', 'queue'].includes(kind)) return 'tcp';
  return 'ping';
}
