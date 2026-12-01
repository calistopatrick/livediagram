import React, { useState, useCallback, useEffect, useMemo, useRef, useContext, createContext } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, Panel, Handle, Position,
  BaseEdge, EdgeLabelRenderer, getBezierPath, getStraightPath, getSmoothStepPath, addEdge, useNodesState, useEdgesState,
  useReactFlow, ConnectionMode, NodeResizer, reconnectEdge,
} from '@xyflow/react';
import { Search, Download, Upload, Trash2, Play, X, Copy, Activity, Plus, Eye, EyeOff, Square } from 'lucide-react';
import htm from 'htm';
import { KINDS, SIDEBAR, colorFor, suggestCheck, LANGUAGE_ABBR } from './catalog.js';
import { boardNodeTypes, createBoardNode, boardMiniColor, BoardTools, PenOverlay } from './board.js';

const html = htm.bind(React.createElement);
const StatusCtx = createContext({ results: {}, nodeStatus: {}, selectEdge: () => {} });

const STATUS_COLORS = {
  online: '#22c55e', warning: '#f59e0b', offline: '#ef4444', error: '#ef4444',
  pending: '#94a3b8', idle: '#94a3b8', running: '#6366f1',
};
const STATUS_TEXT = {
  online: 'Online', warning: 'Atenção', offline: 'Offline', error: 'Erro',
  pending: 'Testando…', idle: 'Sem monitoramento', running: 'Executando…',
};

const uid = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
// Ícone do tipo; para linguagens mostra a sigla (Py, JS, Go...)
function KindIcon({ kind, data, size }) {
  const abbr = kind === 'language' && LANGUAGE_ABBR[data?.language];
  if (abbr) return html`<span className="lang-abbr" style=${{ fontSize: size * 0.62 }}>${abbr}</span>`;
  const Icon = (KINDS[kind] || KINDS.server).icon;
  return html`<${Icon} size=${size} color="white" strokeWidth=${2} />`;
}

const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const HTTP_KINDS = ['api', 'service', 'web', 'function'];
// nome exibido de um nó (equipamento, sticky, frame, forma…)
const NODE_TYPE_NAMES = { image: 'Imagem', draw: 'Desenho', shape: 'Forma', sticky: 'Sticky note', text: 'Texto', frame: 'Frame' };
const nodeName = (n) => {
  if (!n) return '?';
  const text = (n.data.text || '').split('\n')[0].slice(0, 30);
  return n.data.label || n.data.title || text || NODE_TYPE_NAMES[n.type] || '?';
};
const isMonitored = (edge) => !!edge?.data?.check?.enabled && (edge.data.check.type || 'none') !== 'none';

// ============================================================================
// Nó (ícone no diagrama)
// ============================================================================
function DeviceNode({ id, data, selected }) {
  const { nodeStatus } = useContext(StatusCtx);
  const def = KINDS[data.kind] || KINDS.server;
  const color = colorFor(data.kind, data);
  const status = nodeStatus[id];
  const subtitle = def.subtitle ? def.subtitle(data) : '';

  return html`
    <div className=${'device-node' + (selected ? ' selected' : '') + (data.resizable ? ' sized' : '')} style=${{ '--accent': color }}>
      ${data.resizable && html`<${NodeResizer} isVisible=${selected} minWidth=${160} minHeight=${56}
          color=${color} handleClassName="resize-handle" lineClassName="resize-line" />`}
      ${['Top', 'Right', 'Bottom', 'Left'].map((side) => html`
        <${Handle} key=${side} id=${side.toLowerCase()} type="source" position=${Position[side]} className="handle" />`)}
      <div className="node-icon" style=${{ background: color }}><${KindIcon} kind=${data.kind} data=${data} size=${22} /></div>
      <div className="node-text">
        <div className="node-title">${data.label || def.name}</div>
        <div className="node-sub">${subtitle || def.name}</div>
      </div>
      ${status && html`<span className="node-dot" title=${STATUS_TEXT[status]} style=${{ background: STATUS_COLORS[status] }}></span>`}
    </div>`;
}

// ============================================================================
// Conexão (linha) – muda de cor conforme o resultado do teste
// ============================================================================
// <path> SVG escondido usado para medir pontos ao longo da linha
let measurePath = null;
function getMeasurePath(d) {
  if (!measurePath) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('style', 'position:absolute;width:0;height:0;visibility:hidden');
    measurePath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.appendChild(measurePath);
    document.body.appendChild(svg);
  }
  measurePath.setAttribute('d', d);
  return measurePath;
}
function pointOnPath(d, t) {
  const p = getMeasurePath(d);
  const pt = p.getPointAtLength(p.getTotalLength() * t);
  return [pt.x, pt.y];
}
// t (0..1) do ponto da linha mais próximo de (x, y)
function nearestT(d, x, y) {
  const p = getMeasurePath(d);
  const len = p.getTotalLength();
  const dist = (t) => { const pt = p.getPointAtLength(len * t); return (pt.x - x) ** 2 + (pt.y - y) ** 2; };
  let best = 0.5, bestD = Infinity;
  for (let i = 0; i <= 50; i++) { const t = i / 50, dd = dist(t); if (dd < bestD) { bestD = dd; best = t; } }
  for (let step = 0.01; step > 0.0002; step /= 2) {          // refinamento
    for (const t of [best - step, best + step]) {
      if (t < 0 || t > 1) continue;
      const dd = dist(t); if (dd < bestD) { bestD = dd; best = t; }
    }
  }
  return Math.min(0.95, Math.max(0.05, best));
}

function StatusEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, selected }) {
  const { results, selectEdge, runMap } = useContext(StatusCtx);
  const { setEdges, screenToFlowPosition } = useReactFlow();
  const st = data?.style || {};
  const sw = Number(st.width) || 2.2;
  const [path] = st.path === 'straight' ? getStraightPath({ sourceX, sourceY, targetX, targetY })
    : st.path === 'step' || st.path === 'smooth'
      ? getSmoothStepPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition, borderRadius: st.path === 'smooth' ? 12 : 0 })
      : getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const labelT = data?.labelT ?? 0.5;
  const [labelX, labelY] = useMemo(() => pointOnPath(path, labelT), [path, labelT]);
  const [dragging, setDragging] = useState(false);
  const setLabelT = (t) => setEdges((eds) => eds.map((ed) => (ed.id === id ? { ...ed, data: { ...ed.data, labelT: t } } : ed)));

  // Arrastar o rótulo: ele desliza apenas sobre a linha de ligação
  const onPointerDown = (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const startX = e.clientX, startY = e.clientY;
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 3) return;
      moved = true; setDragging(true);
      const pos = screenToFlowPosition({ x: ev.clientX, y: ev.clientY });
      setLabelT(nearestT(path, pos.x, pos.y));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDragging(false);
      if (!moved) selectEdge(id);       // clique simples abre o painel da conexão
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const text = data?.label;
  let status, checkLabel, result, animate, dim = false;
  const step = runMap ? runMap[id] : null;
  if (runMap) {
    // Execução manual (play) em andamento ou aguardando OK: mostra o resultado da execução
    if (!step) { status = 'idle'; checkLabel = ''; dim = true; }
    else if (step.state === 'queued') { status = 'pending'; checkLabel = 'Na fila'; }
    else if (step.state === 'running') { status = 'running'; checkLabel = 'Executando…'; animate = true; }
    else if (step.state === 'cancelled') { status = 'idle'; checkLabel = 'Cancelado'; }
    else { result = step.result; status = result.status; checkLabel = result.label; animate = status === 'online' || status === 'warning'; }
  } else {
    const monitored = isMonitored({ data });
    result = results[id];
    status = monitored ? (result?.status || 'pending') : 'idle';
    checkLabel = monitored ? (result?.label || `${(data.check.type || '').toUpperCase()} …`) : '';
    animate = monitored && (status === 'online' || status === 'warning');
  }
  // cor: o status manda; sem monitoramento usa a cor escolhida pelo usuário
  const color = status === 'idle' && st.color ? st.color : STATUS_COLORS[status];

  // traço: auto (comportamento padrão) | solid | dashed | dotted
  const failed = status === 'offline' || status === 'error';
  const dashMode = st.dash || 'auto';
  let dash, period, flowClass = '';
  if (dashMode === 'auto') {
    dash = failed ? '6 4' : undefined;
    flowClass = animate ? 'edge-flow' : '';
  } else if (dashMode === 'solid') {
    dash = 'none';
  } else {
    dash = dashMode === 'dotted' ? `0.1 ${sw * 2.6}` : `${sw * 3.5} ${sw * 2.5}`;
    period = dashMode === 'dotted' ? 0.1 + sw * 2.6 : sw * 6;
    flowClass = animate ? 'edge-flow-custom' : '';
  }
  const drawWidth = sw + (selected || status === 'running' ? 1.3 : 0);

  // seta: end (→) | start (←) | both (↔) | none
  const arrow = st.arrow || 'end';
  const markerId = `arrow-${id}`;
  const markerSize = 9 + sw * 2.2;

  return html`
    <${React.Fragment}>
      <defs>
        <marker id=${markerId} viewBox="0 0 10 10" refX="8" refY="5" markerUnits="userSpaceOnUse"
                markerWidth=${markerSize} markerHeight=${markerSize} orient="auto-start-reverse">
          <path d="M 0 0 L 10 5 L 0 10 z" fill=${color} />
        </marker>
      </defs>
      <${BaseEdge}
        id=${id} path=${path}
        className=${flowClass + (dim ? ' edge-dim' : '')}
        markerEnd=${arrow === 'end' || arrow === 'both' ? `url(#${markerId})` : undefined}
        markerStart=${arrow === 'start' || arrow === 'both' ? `url(#${markerId})` : undefined}
        interactionWidth=${Math.max(20, sw + 14)}
        style=${{
          stroke: color, strokeWidth: drawWidth, strokeDasharray: dash,
          strokeLinecap: dashMode === 'dotted' ? 'round' : undefined,
          '--dash-period': period ? `${period}px` : undefined,
        }}
      />
      ${(checkLabel || text) && html`
        <${EdgeLabelRenderer}>
          <div className=${'edge-label nodrag nopan' + (dragging ? ' dragging' : '') + (dim ? ' dim' : '') + (status === 'running' ? ' running' : '')}
               style=${{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`, borderColor: color }}
               title=${(result?.detail ? result.detail + '\n' : '') + 'Arraste para mover ao longo da linha · duplo clique centraliza'}
               onPointerDown=${onPointerDown}
               onDoubleClick=${() => setLabelT(0.5)}>
            ${step && html`<span className="step-badge" style=${{ background: color }}>${step.index + 1}</span>`}
            ${text && html`<div className="edge-text">${text}</div>`}
            ${checkLabel && html`<div className="edge-check" style=${{ color }}>
              <span className="dot" style=${{ background: color }}></span>${checkLabel}</div>`}
          </div>
        <//>`}
    <//>`;
}

const nodeTypes = { device: DeviceNode, ...boardNodeTypes };
const edgeTypes = { status: StatusEdge };

// ============================================================================
// Aparência da seta (estilo Miro): tipo de linha, traço, espessura, direção, cor
// ============================================================================
const Mini = ({ children }) => html`<svg width="30" height="14" viewBox="0 0 30 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">${children}</svg>`;
const PATH_OPTS = [
  ['bezier', 'Curva', html`<${Mini}><path d="M2 12 C 14 12, 16 2, 28 2" /><//>`],
  ['straight', 'Reta', html`<${Mini}><path d="M2 12 L28 2" /><//>`],
  ['step', 'Cotovelo', html`<${Mini}><path d="M2 12 H15 V2 H28" /><//>`],
  ['smooth', 'Cotovelo arredondado', html`<${Mini}><path d="M2 12 H11 Q15 12 15 8 V6 Q15 2 19 2 H28" /><//>`],
];
const DASH_OPTS = [
  ['auto', 'Automático (animado quando monitorado)', html`<span className="seg-text">Auto</span>`],
  ['solid', 'Contínuo', html`<${Mini}><path d="M2 7 H28" /><//>`],
  ['dashed', 'Tracejado', html`<${Mini}><path d="M2 7 H28" strokeDasharray="5 3.5" strokeLinecap="butt" /><//>`],
  ['dotted', 'Pontilhado', html`<${Mini}><path d="M2 7 H28" strokeDasharray="0.1 4.5" strokeWidth="2.4" /><//>`],
];
const ARROW_OPTS = [
  ['end', 'Seta no destino', html`<${Mini}><path d="M2 7 H27 M22 3 L27 7 L22 11" /><//>`],
  ['start', 'Seta na origem', html`<${Mini}><path d="M3 7 H28 M8 3 L3 7 L8 11" /><//>`],
  ['both', 'Seta nas duas pontas', html`<${Mini}><path d="M3 7 H27 M8 3 L3 7 L8 11 M22 3 L27 7 L22 11" /><//>`],
  ['none', 'Sem seta', html`<${Mini}><path d="M2 7 H28" /><//>`],
];
const EDGE_COLORS = ['', '#475569', '#0f172a', '#3b82f6', '#8b5cf6', '#ec4899', '#f97316', '#14b8a6'];

const Segmented = ({ value, options, onChange }) => html`
  <div className="seg">
    ${options.map(([v, title, icon]) => html`<button key=${v} type="button" title=${title}
        className=${'seg-btn' + (value === v ? ' active' : '')} onClick=${() => onChange(v)}>${icon}</button>`)}
  </div>`;

function EdgeStyleEditor({ value, onChange, monitored }) {
  const st = value || {};
  const set = (k) => (v) => onChange({ ...st, [k]: v });
  const width = Number(st.width) || 2.2;
  return html`
    <div className="style-editor">
      <div className="style-row"><span>Linha</span><${Segmented} value=${st.path || 'bezier'} options=${PATH_OPTS} onChange=${set('path')} /></div>
      <div className="style-row"><span>Traço</span><${Segmented} value=${st.dash || 'auto'} options=${DASH_OPTS} onChange=${set('dash')} /></div>
      <div className="style-row"><span>Seta</span><${Segmented} value=${st.arrow || 'end'} options=${ARROW_OPTS} onChange=${set('arrow')} /></div>
      <div className="style-row"><span>Espessura</span>
        <input type="range" min="1" max="8" step="0.5" value=${width} onInput=${(e) => set('width')(Number(e.target.value))} />
        <span className="width-val">${width}px</span>
      </div>
      <div className="style-row"><span>Cor</span>
        <div className="swatches">
          ${EDGE_COLORS.map((c) => html`<button key=${c || 'default'} type="button" title=${c || 'Padrão'}
              className=${'swatch' + ((st.color || '') === c ? ' active' : '') + (c ? '' : ' default')}
              style=${{ background: c || undefined }} onClick=${() => set('color')(c)}></button>`)}
          <input type="color" title="Outra cor" value=${st.color || '#94a3b8'} onInput=${(e) => set('color')(e.target.value)} />
        </div>
      </div>
      ${monitored && st.color && html`<div className="hint">Com monitoramento ativo a cor segue o status (verde/amarelo/vermelho).</div>`}
      <button type="button" className="btn" onClick=${() => onChange({})}>Restaurar padrão</button>
    </div>`;
}

// ============================================================================
// Barra lateral (arrastar e soltar)
// ============================================================================
function Sidebar({ onAdd }) {
  const [q, setQ] = useState('');
  const query = q.trim().toLowerCase();

  const onDragStart = (e, item) => {
    e.dataTransfer.setData('application/livediagram', JSON.stringify(item));
    e.dataTransfer.effectAllowed = 'move';
  };

  return html`
    <aside className="sidebar">
      <div className="brand"><${Activity} size=${20} /> Live Diagram</div>
      <label className="search">
        <${Search} size=${15} />
        <input placeholder="Buscar componente…" value=${q} onInput=${(e) => setQ(e.target.value)} />
      </label>
      <div className="palette">
        ${SIDEBAR.map((group) => {
          const items = group.items.filter((it) => {
            const name = (it.label || KINDS[it.kind].name).toLowerCase();
            return !query || name.includes(query) || KINDS[it.kind].name.toLowerCase().includes(query);
          });
          if (!items.length) return null;
          return html`
            <section key=${group.title}>
              <h4>${group.title}</h4>
              <div className="grid">
                ${items.map((it, i) => {
                  const def = KINDS[it.kind];
                  const color = colorFor(it.kind, it.defaults);
                  return html`
                    <div key=${i} className="palette-item" draggable="true"
                         onDragStart=${(e) => onDragStart(e, it)}
                         onDoubleClick=${() => onAdd(it)}
                         title="Arraste para a tela (ou dê duplo clique)">
                      <div className="palette-icon" style=${{ background: color }}><${KindIcon} kind=${it.kind} data=${it.defaults} size=${18} /></div>
                      <span>${it.label || def.name}</span>
                    </div>`;
                })}
              </div>
            </section>`;
        })}
      </div>
      <div className="sidebar-hint">Arraste os ícones para a tela. Ligue os pontos das bordas para conectar. <kbd>Delete</kbd> apaga.</div>
    </aside>`;
}

// ============================================================================
// Painel de propriedades (lado direito)
// ============================================================================
function Field({ field, value, onChange }) {
  const v = value ?? '';
  if (field.type === 'select') {
    return html`<select value=${v} onChange=${(e) => onChange(e.target.value)}>
      ${field.options.map((o) => html`<option key=${o} value=${o}>${o || '— selecione —'}</option>`)}
    </select>`;
  }
  if (field.type === 'textarea') {
    return html`<textarea rows="3" value=${v} placeholder=${field.placeholder || ''} onChange=${(e) => onChange(e.target.value)} />`;
  }
  return html`<input type=${field.type === 'number' ? 'number' : 'text'} value=${v}
    placeholder=${field.placeholder || ''} onChange=${(e) => onChange(e.target.value)} />`;
}

// ============================================================================
// Editor de requisição HTTP (método, autenticação, headers, body)
// ============================================================================
const BODY_TYPES = [['none', 'Sem body'], ['json', 'JSON'], ['xml', 'XML / SOAP'], ['form', 'Form (x-www-form-urlencoded)'], ['text', 'Texto']];
const AUTH_TYPES = [['none', 'Nenhuma'], ['bearer', 'Bearer Token (JWT / OAuth2)'], ['basic', 'Basic (usuário e senha)'], ['apikey', 'API Key']];
const BODY_PLACEHOLDER = {
  json: '{\n  "usuario": "admin",\n  "senha": "***"\n}',
  xml: '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">\n  <soapenv:Body>\n    ...\n  </soapenv:Body>\n</soapenv:Envelope>',
  form: 'usuario=admin&senha=***',
  text: '',
};

const Select = ({ value, options, onChange }) => html`
  <select value=${value} onChange=${(e) => onChange(e.target.value)}>
    ${options.map(([v, l]) => html`<option key=${v} value=${v}>${l}</option>`)}
  </select>`;

function Secret({ value, placeholder, onChange }) {
  const [show, setShow] = useState(false);
  return html`<div className="secret">
    <input type=${show ? 'text' : 'password'} value=${value || ''} placeholder=${placeholder || ''} autoComplete="off"
           onChange=${(e) => onChange(e.target.value)} />
    <button type="button" className="icon-btn" title=${show ? 'Ocultar' : 'Mostrar'} onClick=${() => setShow(!show)}>
      ${show ? html`<${EyeOff} size=${14} />` : html`<${Eye} size=${14} />`}</button>
  </div>`;
}

function RequestEditor({ value, onChange, inherited, methodOptions }) {
  const req = value || {};
  const auth = req.auth || { type: 'none' };
  const headers = req.headers || [];
  const bodyType = req.bodyType || 'none';
  const set = (patch) => onChange({ ...req, ...patch });
  const setAuth = (patch) => set({ auth: { ...auth, ...patch } });
  const setHeader = (i, patch) => set({ headers: headers.map((h, j) => (j === i ? { ...h, ...patch } : h)) });
  const [tab, setTab] = useState(bodyType !== 'none' ? 'body' : 'auth');

  let jsonError = '';
  if (bodyType === 'json' && req.body?.trim()) {
    try { JSON.parse(req.body); } catch (err) { jsonError = err.message; }
  }
  const tabs = [
    ['auth', 'Autenticação', auth.type !== 'none'],
    ['headers', headers.length ? `Headers (${headers.length})` : 'Headers', headers.length > 0],
    ['body', 'Body', bodyType !== 'none'],
  ];

  return html`
    <div className="req-editor">
      ${methodOptions && html`<label>Método
        <${Select} value=${req.method || 'GET'} options=${methodOptions.map((m) => [m, m])} onChange=${(v) => set({ method: v })} /></label>`}
      <div className="tabs">
        ${tabs.map(([k, l, on]) => html`<button key=${k} type="button" className=${'tab' + (tab === k ? ' active' : '')} onClick=${() => setTab(k)}>
          ${l}${on && html`<span className="tab-dot"></span>`}</button>`)}
      </div>

      ${tab === 'auth' && html`<div className="tab-body">
        <label>Tipo<${Select} value=${auth.type || 'none'} options=${AUTH_TYPES} onChange=${(v) => setAuth({ type: v })} /></label>
        ${auth.type === 'none' && inherited?.auth && html`<div className="hint">Usando a autenticação do nó de destino (${inherited.auth}).</div>`}
        ${auth.type === 'bearer' && html`<${React.Fragment}>
          <label>Token<${Secret} value=${auth.token} placeholder="eyJhbGciOi…" onChange=${(v) => setAuth({ token: v })} /></label>
          <div className="hint">Enviado como <code>Authorization: Bearer {token}</code></div>
        <//>`}
        ${auth.type === 'basic' && html`<div className="row">
          <label>Usuário<input value=${auth.username || ''} onChange=${(e) => setAuth({ username: e.target.value })} /></label>
          <label>Senha<${Secret} value=${auth.password} onChange=${(v) => setAuth({ password: v })} /></label>
        </div>`}
        ${auth.type === 'apikey' && html`<${React.Fragment}>
          <div className="row">
            <label>Nome<input value=${auth.keyName || ''} placeholder="X-API-Key" onChange=${(e) => setAuth({ keyName: e.target.value })} /></label>
            <label>Enviar em<${Select} value=${auth.keyIn || 'header'} options=${[['header', 'Header'], ['query', 'Query string']]} onChange=${(v) => setAuth({ keyIn: v })} /></label>
          </div>
          <label>Valor<${Secret} value=${auth.keyValue} onChange=${(v) => setAuth({ keyValue: v })} /></label>
        <//>`}
      </div>`}

      ${tab === 'headers' && html`<div className="tab-body">
        ${headers.map((h, i) => html`<div key=${i} className="kv">
          <input type="checkbox" checked=${h.enabled !== false} title="Ativo" onChange=${(e) => setHeader(i, { enabled: e.target.checked })} />
          <input placeholder="Header" value=${h.key || ''} onChange=${(e) => setHeader(i, { key: e.target.value })} />
          <input placeholder="Valor" value=${h.value || ''} onChange=${(e) => setHeader(i, { value: e.target.value })} />
          <button type="button" className="icon-btn" title="Remover" onClick=${() => set({ headers: headers.filter((_, j) => j !== i) })}><${X} size=${14} /></button>
        </div>`)}
        <button type="button" className="btn" onClick=${() => set({ headers: [...headers, { key: '', value: '', enabled: true }] })}><${Plus} size=${14} /> Adicionar header</button>
        ${inherited?.headers > 0 && html`<div className="hint">+ ${inherited.headers} header(s) herdado(s) do nó de destino.</div>`}
        <div className="hint">Ex.: <code>SOAPAction</code>, <code>Accept</code>, <code>X-Tenant</code>…</div>
      </div>`}

      ${tab === 'body' && html`<div className="tab-body">
        <label>Formato<${Select} value=${bodyType} options=${BODY_TYPES} onChange=${(v) => set({ bodyType: v })} /></label>
        ${bodyType === 'none' && inherited?.body && html`<div className="hint">Usando o body do nó de destino (${inherited.body}).</div>`}
        ${bodyType !== 'none' && html`<${React.Fragment}>
          <textarea className="code" rows="9" spellCheck="false" value=${req.body || ''} placeholder=${BODY_PLACEHOLDER[bodyType]}
                    onChange=${(e) => set({ body: e.target.value })} />
          ${jsonError && html`<div className="hint error">JSON inválido: ${jsonError}</div>`}
          ${bodyType === 'json' && req.body?.trim() && !jsonError && html`<button type="button" className="btn"
              onClick=${() => set({ body: JSON.stringify(JSON.parse(req.body), null, 2) })}>Formatar JSON</button>`}
        <//>`}
      </div>`}
    </div>`;
}

function NodePanel({ node, onChange, onResizable, onDelete, onDuplicate, onClose }) {
  const def = KINDS[node.data.kind];
  const set = (key) => (val) => onChange({ [key]: val });
  return html`
    <div className="panel">
      <header>
        <div className="panel-icon" style=${{ background: colorFor(node.data.kind, node.data) }}><${KindIcon} kind=${node.data.kind} data=${node.data} size=${18} /></div>
        <div><div className="panel-kind">${def.name}</div><div className="panel-title">${node.data.label || def.name}</div></div>
        <button className="icon-btn" onClick=${onClose} title="Fechar"><${X} size=${16} /></button>
      </header>
      <div className="panel-body">
        <label className="switch" title="Mostra alças nas bordas do quadrado para aumentar/diminuir">
          <input type="checkbox" checked=${!!node.data.resizable} onChange=${(e) => onResizable(e.target.checked)} />
          <span>Editar tamanho do quadrado</span>
        </label>
        ${node.data.resizable && html`<div className="hint">Arraste as bordas ou os cantos do quadrado selecionado. Desmarque para voltar ao tamanho padrão.</div>`}
        <label>Nome<${Field} field=${{ key: 'label' }} value=${node.data.label} onChange=${set('label')} /></label>
        ${def.fields.map((f) => html`<label key=${f.key}>${f.label}<${Field} field=${f} value=${node.data[f.key]} onChange=${set(f.key)} /></label>`)}
        <label>Descrição<${Field} field=${{ type: 'textarea', placeholder: 'O que este componente faz…' }} value=${node.data.description} onChange=${set('description')} /></label>
        ${HTTP_KINDS.includes(node.data.kind) && html`<${React.Fragment}>
          <div className="section-title">Requisição (conexão)</div>
          <div className="hint">Método, token, headers e body usados pelas conexões que testam este nó via HTTP. Cada conexão pode sobrescrever.</div>
          <${RequestEditor} value=${node.data.request} onChange=${set('request')} methodOptions=${HTTP_METHODS} />
        <//>`}
      </div>
      <footer>
        <button className="btn" onClick=${onDuplicate}><${Copy} size=${14} /> Duplicar</button>
        <button className="btn danger" onClick=${onDelete}><${Trash2} size=${14} /> Excluir</button>
      </footer>
    </div>`;
}

function EdgePanel({ edge, nodes, result, onChange, onTest, onDelete, onClose }) {
  const source = nodes.find((n) => n.id === edge.source);
  const target = nodes.find((n) => n.id === edge.target);
  const td = target?.data || {};
  const check = edge.data?.check || {};
  const type = check.type || 'none';
  const setCheck = (key) => (val) => onChange({ check: { ...check, [key]: val } });
  const inferredHost = td.ip || td.host || td.hostname || '';
  const inferredUrl = td.url ? td.url.replace(/\/$/, '') + (td.healthPath || '') : (inferredHost ? `http://${inferredHost}${td.port ? ':' + td.port : ''}` : '');
  const monitored = isMonitored(edge);
  const status = monitored ? (result?.status || 'pending') : 'idle';
  const nodeReq = td.request || {};
  const inherited = {
    auth: (nodeReq.auth?.type || 'none') !== 'none' ? AUTH_TYPES.find(([k]) => k === nodeReq.auth.type)?.[1] : '',
    headers: (nodeReq.headers || []).filter((h) => h.key).length,
    body: (nodeReq.bodyType || 'none') !== 'none' && nodeReq.body ? BODY_TYPES.find(([k]) => k === nodeReq.bodyType)?.[1] : '',
  };
  const methodOpts = [['', `Herdar do nó (${nodeReq.method || 'GET'})`], ...HTTP_METHODS.map((m) => [m, m])];

  return html`
    <div className="panel">
      <header>
        <div className="panel-icon" style=${{ background: STATUS_COLORS[status] }}><${Activity} size=${18} color="white" /></div>
        <div><div className="panel-kind">Conexão</div>
          <div className="panel-title">${nodeName(source)} → ${nodeName(target)}</div></div>
        <button className="icon-btn" onClick=${onClose}><${X} size=${16} /></button>
      </header>
      <div className="panel-body">
        <label>Rótulo da conexão
          <${Field} field=${{ placeholder: 'ex.: JDBC, REST, VPN…' }} value=${edge.data?.label} onChange=${(v) => onChange({ label: v })} /></label>

        <div className="section-title">Aparência</div>
        <${EdgeStyleEditor} value=${edge.data?.style} monitored=${monitored} onChange=${(s) => onChange({ style: s })} />

        <div className="section-title">Monitoramento</div>
        <label className="switch">
          <input type="checkbox" checked=${!!check.enabled} onChange=${(e) => setCheck('enabled')(e.target.checked)} />
          <span>Ativar teste contínuo</span>
        </label>
        <label>Tipo de teste
          <${Field} field=${{ type: 'select', options: ['none', 'ping', 'tcp', 'http'] }} value=${type} onChange=${setCheck('type')} /></label>

        ${(type === 'ping' || type === 'tcp') && html`
          <label>IP / Host de destino
            <${Field} field=${{ placeholder: inferredHost ? `${inferredHost} (do nó destino)` : '10.0.0.5' }} value=${check.host} onChange=${setCheck('host')} /></label>`}
        ${type === 'tcp' && html`
          <label>Porta
            <${Field} field=${{ type: 'number', placeholder: td.port ? `${td.port} (do nó destino)` : '5432' }} value=${check.port} onChange=${setCheck('port')} /></label>`}
        ${type === 'http' && html`
          <${React.Fragment}>
            <label>URL
              <${Field} field=${{ placeholder: inferredUrl ? `${inferredUrl} (do nó destino)` : 'https://api.empresa.com/health' }} value=${check.url} onChange=${setCheck('url')} /></label>
            <div className="row">
              <label>Método<${Select} value=${check.method || ''} options=${methodOpts} onChange=${setCheck('method')} /></label>
              <label>Status esperado<${Field} field=${{ placeholder: '2xx,3xx' }} value=${check.expected} onChange=${setCheck('expected')} /></label>
            </div>
            <label className="switch">
              <input type="checkbox" checked=${check.verify_ssl === false} onChange=${(e) => setCheck('verify_ssl')(!e.target.checked)} />
              <span>Ignorar certificado SSL (autoassinado)</span>
            </label>
            <div className="section-title">Requisição</div>
            <${RequestEditor} value=${check.request} onChange=${setCheck('request')} inherited=${inherited} />
          <//>`}
        ${type !== 'none' && html`<${React.Fragment}>
          <div className="row">
            <label>Intervalo (s)<${Field} field=${{ type: 'number', placeholder: '10' }} value=${check.interval} onChange=${setCheck('interval')} /></label>
            <label>Timeout (s)<${Field} field=${{ type: 'number', placeholder: '3' }} value=${check.timeout} onChange=${setCheck('timeout')} /></label>
          </div>
          <button className="btn primary" onClick=${onTest}><${Play} size=${14} /> Testar agora</button>
        <//>`}

        ${result && html`
          <div className="result" style=${{ borderColor: STATUS_COLORS[result.status] }}>
            <div className="result-head" style=${{ color: STATUS_COLORS[result.status] }}>
              <span className="dot" style=${{ background: STATUS_COLORS[result.status] }}></span>
              ${STATUS_TEXT[result.status] || result.status} — ${result.label}
            </div>
            <div className="result-detail">${result.detail}</div>
            ${result.response && html`<details className="result-response"><summary>Resposta do servidor</summary><pre>${result.response}</pre></details>`}
            <div className="result-time">Último teste: ${new Date(result.checked_at * 1000).toLocaleTimeString('pt-BR')}</div>
          </div>`}
      </div>
      <footer><button className="btn danger" onClick=${onDelete}><${Trash2} size=${14} /> Excluir conexão</button></footer>
    </div>`;
}

// ============================================================================
// Execução manual do fluxo (botão play, estilo n8n)
// ============================================================================
const hasTest = (e) => (e.data?.check?.type || 'none') !== 'none';

// Ordem de execução: segue o sentido das setas a partir dos nós de origem
// (sem conexões chegando), da esquerda para a direita. Ciclos vão para o final.
function executionOrder(nodes, edges) {
  const runnable = edges.filter(hasTest);
  const pos = Object.fromEntries(nodes.map((n) => [n.id, n.position || { x: 0, y: 0 }]));
  const byPos = (a, b) => (pos[a]?.x ?? 0) - (pos[b]?.x ?? 0) || (pos[a]?.y ?? 0) - (pos[b]?.y ?? 0);
  const indeg = Object.fromEntries(nodes.map((n) => [n.id, 0]));
  runnable.forEach((e) => { indeg[e.target] = (indeg[e.target] || 0) + 1; });

  const queue = nodes.map((n) => n.id).filter((id) => !indeg[id]).sort(byPos);
  const order = [], used = new Set();
  while (queue.length) {
    const id = queue.shift();
    const outs = runnable.filter((e) => e.source === id && !used.has(e.id)).sort((a, b) => byPos(a.target, b.target));
    for (const e of outs) {
      order.push(e); used.add(e.id);
      if (--indeg[e.target] === 0) queue.push(e.target);
    }
  }
  runnable.filter((e) => !used.has(e.id)).sort((a, b) => byPos(a.source, b.source)).forEach((e) => order.push(e));
  return order;
}

function RunPanel({ run, edges, nodes, onOk, onStop, onSelect }) {
  const label = (id) => nodeName(nodes.find((n) => n.id === id));
  const done = run.steps.filter((s) => s.state === 'done');
  const ok = done.filter((s) => s.result.status === 'online').length;
  const warn = done.filter((s) => s.result.status === 'warning').length;
  const fail = done.length - ok - warn;
  const running = run.phase === 'running';
  const secs = (((run.finishedAt || Date.now()) - run.startedAt) / 1000).toFixed(1);

  return html`
    <div className="run-panel nodrag nopan nowheel">
      <div className="run-head">
        ${running ? html`<span className="spinner"></span>` : html`<span className="dot" style=${{ background: fail ? STATUS_COLORS.offline : warn ? STATUS_COLORS.warning : STATUS_COLORS.online, width: 10, height: 10 }}></span>`}
        <strong>${running ? 'Executando fluxo…' : (run.cancelled ? 'Execução interrompida' : 'Execução concluída')}</strong>
        <span className="run-time">${secs}s</span>
      </div>
      ${run.paused > 0 && html`<div className="run-note">⏸ ${run.paused} monitoramento(s) contínuo(s) pausado(s) — voltam ao clicar em OK.</div>`}
      <ol className="run-steps">
        ${run.steps.map((s) => {
          const e = edges.find((x) => x.id === s.edgeId);
          const st = s.state === 'done' ? s.result.status : s.state === 'running' ? 'running' : 'pending';
          return html`<li key=${s.edgeId} onClick=${() => onSelect(s.edgeId)} title=${s.result?.detail || ''}>
            <span className="step-badge" style=${{ background: STATUS_COLORS[st] }}>${s.index + 1}</span>
            <div className="run-step-text">
              <div className="run-step-name">${e?.data?.label || (e?.data?.check?.type || '').toUpperCase()} <span className="muted">${label(e?.source)} → ${label(e?.target)}</span></div>
              <div className="run-step-res" style=${{ color: STATUS_COLORS[st] }}>
                ${s.state === 'done' ? s.result.label : s.state === 'running' ? 'Executando…' : s.state === 'cancelled' ? 'Cancelado' : 'Na fila'}</div>
            </div>
          </li>`;
        })}
      </ol>
      ${!running && html`<div className="run-summary">
        <span className="pill green">${ok} ok</span>
        ${warn > 0 && html`<span className="pill amber">${warn} atenção</span>`}
        <span className="pill red">${fail} falha(s)</span>
      </div>`}
      <div className="run-actions">
        ${running
          ? html`<button className="btn danger" onClick=${onStop}><${Square} size=${13} /> Parar</button>`
          : html`<button className="btn primary" onClick=${onOk}>OK</button>`}
      </div>
    </div>`;
}

// ============================================================================
// Aplicação
// ============================================================================
function Flow() {
  const [nodes, setNodes, onNodesChange] = useNodesState([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState([]);
  const [results, setResults] = useState({});
  const [selected, setSelected] = useState(null); // {type:'node'|'edge', id}
  const [loaded, setLoaded] = useState(false);
  const [wsOnline, setWsOnline] = useState(false);
  const [run, setRun] = useState(null); // execução manual: { phase, steps, paused, startedAt, finishedAt }
  const cancelRun = useRef(false);
  const { screenToFlowPosition, setViewport, getViewport } = useReactFlow();
  const wrapper = useRef(null);
  const fileInput = useRef(null);

  // ---------- carregar diagrama salvo ----------
  useEffect(() => {
    fetch('/api/diagram').then((r) => r.json()).then((d) => {
      setNodes(d.nodes || []);
      setEdges(d.edges || []);
      setResults(d.results || {});
      if (d.viewport) setViewport(d.viewport);
      setLoaded(true);
    }).catch(() => setLoaded(true));
  }, []);

  // ---------- salvar automaticamente ----------
  const save = useCallback(() => {
    const clean = (arr) => arr.map(({ selected, dragging, ...rest }) => rest);
    fetch('/api/diagram', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodes: clean(nodes), edges: clean(edges), viewport: getViewport() }),
    });
  }, [nodes, edges, getViewport]);

  useEffect(() => {
    if (!loaded) return;
    const t = setTimeout(save, 600);
    return () => clearTimeout(t);
  }, [nodes, edges, loaded]);

  // ---------- WebSocket: status ao vivo ----------
  useEffect(() => {
    let ws, retry, keepAlive, closed = false;
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      ws.onopen = () => { setWsOnline(true); keepAlive = setInterval(() => ws.readyState === 1 && ws.send('ping'), 20000); };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'snapshot') setResults(msg.results || {});
        if (msg.type === 'status') setResults((r) => ({ ...r, [msg.edgeId]: msg.result }));
      };
      ws.onclose = () => { setWsOnline(false); clearInterval(keepAlive); if (!closed) retry = setTimeout(connect, 2000); };
    };
    connect();
    return () => { closed = true; clearTimeout(retry); clearInterval(keepAlive); ws && ws.close(); };
  }, []);

  const runMap = useMemo(() => (run ? Object.fromEntries(run.steps.map((s) => [s.edgeId, s])) : null), [run]);

  // status de cada nó = pior status das conexões que chegam nele
  // (durante a execução manual, usa o resultado da execução)
  const nodeStatus = useMemo(() => {
    const rank = { online: 1, warning: 2, offline: 3, error: 3 };
    const out = {};
    for (const e of edges) {
      let s;
      if (runMap) s = runMap[e.id]?.state === 'done' ? runMap[e.id].result.status : null;
      else s = isMonitored(e) && results[e.id] ? results[e.id].status : null;
      if (!s) continue;
      if (!out[e.target] || rank[s] > rank[out[e.target]]) out[e.target] = s;
    }
    return out;
  }, [edges, results, runMap]);

  // ---------- executar fluxo (play) ----------
  const setMonitorPaused = (paused) => fetch('/api/monitor', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paused, ttl: 120 }),
  }).catch(() => {});

  const runFlow = async () => {
    if (run) return;
    const order = executionOrder(nodes, edges);
    if (!order.length) { alert('Nenhuma conexão com tipo de teste configurado (ping, tcp ou http).'); return; }

    // 1) pausa os monitoramentos contínuos ativos (as flags das conexões não são alteradas,
    //    então ao retomar voltam exatamente os que estavam ativos)
    const paused = edges.filter(isMonitored).length;
    if (paused) await setMonitorPaused(true);

    // 2) executa cada conexão na ordem do fluxo
    cancelRun.current = false;
    setSelected(null);
    setRun({ phase: 'running', steps: order.map((e, i) => ({ edgeId: e.id, index: i, state: 'queued' })), paused, startedAt: Date.now() });
    const update = (fn) => setRun((r) => r && { ...r, steps: r.steps.map(fn) });

    for (let i = 0; i < order.length; i++) {
      if (cancelRun.current) {
        update((s) => (s.index >= i ? { ...s, state: 'cancelled' } : s));
        break;
      }
      update((s) => (s.index === i ? { ...s, state: 'running' } : s));
      let result;
      try {
        result = await fetch('/api/check', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ edge: order[i], nodes }),
        }).then((r) => r.json());
      } catch (err) {
        result = { status: 'error', label: 'ERRO', detail: String(err) };
      }
      update((s) => (s.index === i ? { ...s, state: 'done', result } : s));
    }

    // 3) fica na tela com o resultado até o usuário clicar em OK
    setRun((r) => r && { ...r, phase: 'done', finishedAt: Date.now(), cancelled: cancelRun.current });
  };

  // 4) OK: fecha a execução e retoma os monitoramentos que estavam ativos
  const finishRun = () => {
    if (run?.paused) setMonitorPaused(false);
    setRun(null);
  };

  // mantém a pausa viva enquanto a execução estiver aberta (se a aba fechar, expira em 2 min)
  useEffect(() => {
    if (!run?.paused) return;
    const t = setInterval(() => setMonitorPaused(true), 30000);
    return () => clearInterval(t);
  }, [!!run?.paused]);

  const counts = useMemo(() => {
    const c = { online: 0, warning: 0, offline: 0 };
    for (const e of edges) {
      if (!isMonitored(e)) continue;
      const s = results[e.id]?.status;
      if (s === 'online') c.online++; else if (s === 'warning') c.warning++; else if (s) c.offline++;
    }
    return c;
  }, [edges, results]);

  // ---------- criar nós ----------
  const createNode = useCallback((item, position) => {
    const def = KINDS[item.kind];
    const node = {
      id: uid('n'), type: 'device', position,
      data: { kind: item.kind, label: item.label || def.name, ...(item.defaults || {}) },
    };
    setNodes((nds) => nds.concat(node));
    setSelected({ type: 'node', id: node.id });
  }, []);

  // ---------- quadro branco: frames, sticky, texto, formas, caneta, imagens ----------
  const [tool, setTool] = useState('select');
  const [pen, setPen] = useState({ color: '#0f172a', width: 4 });
  const imageInput = useRef(null);
  const imagePos = useRef(null);

  const viewCenter = () => {
    const box = wrapper.current.getBoundingClientRect();
    return screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
  };
  const addBoardNode = (node) => {
    setNodes((nds) => nds.map((n) => (n.selected ? { ...n, selected: false } : n)).concat({ ...node, selected: true }));
    setSelected(null);
  };

  // envia a imagem ao servidor e insere no quadro (tamanho máx. 480px)
  const insertImage = async (file, pos) => {
    if (!file || !file.type.startsWith('image/')) return;
    const res = await fetch(`/api/upload?name=${encodeURIComponent(file.name || 'imagem')}`, {
      method: 'POST', headers: { 'Content-Type': file.type }, body: file,
    }).then((r) => r.json()).catch((err) => ({ error: String(err) }));
    if (!res.url) { alert(res.error || 'Falha ao enviar a imagem'); return; }
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
      const at = pos || viewCenter();
      addBoardNode({ id: uid('b'), type: 'image', position: { x: at.x - w / 2, y: at.y - h / 2 }, width: w, height: h, data: { src: res.url, name: file.name } });
    };
    img.src = res.url;
  };
  const pickImage = (pos) => { imagePos.current = pos || null; imageInput.current.click(); };

  const onPaneClick = (e) => {
    setSelected(null);
    if (tool === 'select' || tool === 'pen') return;
    const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    if (tool === 'image') { pickImage(pos); setTool('select'); return; }
    const node = createBoardNode(tool, pos);
    if (node) addBoardNode(node);
    setTool('select');
  };

  // colar imagem (Ctrl+V)
  useEffect(() => {
    const onPaste = (e) => {
      if (e.target.closest?.('input, textarea, [contenteditable]')) return;
      const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
      if (file) { e.preventDefault(); insertImage(file); }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  // atalhos de teclado (iguais ao Miro)
  useEffect(() => {
    const keys = { v: 'select', f: 'frame', n: 'sticky', t: 'text', s: 'shape:rect', p: 'pen' };
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
      const k = e.key.toLowerCase();
      if (e.key === 'Escape') setTool('select');
      else if (k === 'i') pickImage();
      else if (keys[k]) setTool(keys[k]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // mover um frame leva junto os elementos que estão dentro dele
  const frameDrag = useRef(null);
  const box = (n) => ({ x: n.position.x, y: n.position.y, w: n.measured?.width ?? n.width ?? 0, h: n.measured?.height ?? n.height ?? 0 });
  const onNodeDragStart = (_, node, dragged) => {
    if (node.type !== 'frame') { frameDrag.current = null; return; }
    const f = box(node);
    const moving = new Set(dragged.map((n) => n.id));
    const children = nodes.filter((n) => {
      if (moving.has(n.id)) return false;
      const b = box(n), cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      return cx > f.x && cx < f.x + f.w && cy > f.y && cy < f.y + f.h;
    }).map((n) => [n.id, { ...n.position }]);
    frameDrag.current = { id: node.id, x0: node.position.x, y0: node.position.y, children: new Map(children) };
  };
  const onNodeDrag = (_, node) => {
    const fd = frameDrag.current;
    if (!fd || node.id !== fd.id || !fd.children.size) return;
    const dx = node.position.x - fd.x0, dy = node.position.y - fd.y0;
    setNodes((nds) => nds.map((n) => {
      const p = fd.children.get(n.id);
      return p ? { ...n, position: { x: p.x + dx, y: p.y + dy } } : n;
    }));
  };

  const onDragOver = useCallback((e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }, []);
  const onDrop = useCallback((e) => {
    e.preventDefault();
    const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const file = [...(e.dataTransfer.files || [])].find((f) => f.type.startsWith('image/'));
    if (file) { insertImage(file, pos); return; }
    const raw = e.dataTransfer.getData('application/livediagram');
    if (!raw) return;
    createNode(JSON.parse(raw), { x: pos.x - 90, y: pos.y - 30 });
  }, [screenToFlowPosition, createNode]);

  const addAtCenter = useCallback((item) => {
    const box = wrapper.current.getBoundingClientRect();
    const pos = screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
    createNode(item, { x: pos.x - 90 + Math.random() * 40, y: pos.y - 30 + Math.random() * 40 });
  }, [screenToFlowPosition, createNode]);

  // ---------- conectar ----------
  const onConnect = useCallback((params) => {
    if (params.source === params.target) return;
    const target = nodes.find((n) => n.id === params.target);
    const edge = {
      ...params, id: uid('e'), type: 'status',
      // destino que não é equipamento (sticky, forma, imagem…) não recebe teste
      data: { label: '', check: { enabled: false, type: target?.type === 'device' ? suggestCheck(target?.data.kind) : 'none', interval: 10, timeout: 3 } },
    };
    setEdges((eds) => addEdge(edge, eds));
    setSelected({ type: 'edge', id: edge.id });
  }, [nodes]);

  // ---------- edição ----------
  const updateNode = (id, patch) => setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)));
  // Liga/desliga o redimensionamento; ao desligar remove o tamanho salvo (volta ao padrão)
  const setNodeResizable = (id, on) => setNodes((nds) => nds.map((n) => {
    if (n.id !== id) return n;
    const { width, height, style, ...rest } = n;
    const { width: _w, height: _h, ...restStyle } = style || {};
    return on ? { ...n, data: { ...n.data, resizable: true } }
      : { ...rest, style: restStyle, data: { ...n.data, resizable: false } };
  }));

  // ---------- reconectar: arrastar a ponta de uma seta para outro ponto ----------
  // (soltar no vazio não faz nada: a seta continua onde estava)
  const onReconnect = useCallback((oldEdge, conn) => {
    if (conn.source === conn.target) return;
    // mantém o mesmo id (preserva resultados, configuração de teste e seleção)
    setEdges((eds) => reconnectEdge(oldEdge, conn, eds, { shouldReplaceId: false }));
    setSelected({ type: 'edge', id: oldEdge.id });
  }, []);
  const updateEdge = (id, patch) => setEdges((eds) => eds.map((e) => (e.id === id ? { ...e, data: { ...e.data, ...patch } } : e)));
  const deleteNode = (id) => {
    setNodes((nds) => nds.filter((n) => n.id !== id));
    setEdges((eds) => eds.filter((e) => e.source !== id && e.target !== id));
    setSelected(null);
  };
  const deleteEdge = (id) => { setEdges((eds) => eds.filter((e) => e.id !== id)); setSelected(null); };
  const duplicateNode = (node) => {
    const { label, ...rest } = node.data;
    createNode({ kind: node.data.kind, label: `${label} (cópia)`, defaults: rest },
      { x: node.position.x + 40, y: node.position.y + 40 });
  };

  const testEdge = async (edge) => {
    setResults((r) => ({ ...r, [edge.id]: undefined }));
    const res = await fetch('/api/check', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ edge, nodes }),
    }).then((r) => r.json());
    setResults((r) => ({ ...r, [edge.id]: res }));
  };

  // ---------- exportar / importar ----------
  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ nodes, edges }, null, 2)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'diagrama.json' });
    a.click();
  };
  const importJson = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    file.text().then((txt) => {
      const d = JSON.parse(txt);
      setNodes(d.nodes || []); setEdges(d.edges || []); setSelected(null);
    });
    e.target.value = '';
  };
  const clearAll = () => {
    if (confirm('Apagar todo o diagrama?')) { setNodes([]); setEdges([]); setSelected(null); }
  };

  const selectEdge = useCallback((id) => setSelected({ type: 'edge', id }), []);
  const selNode = selected?.type === 'node' ? nodes.find((n) => n.id === selected.id) : null;
  const selEdge = selected?.type === 'edge' ? edges.find((e) => e.id === selected.id) : null;

  return html`
    <${StatusCtx.Provider} value=${{ results, nodeStatus, selectEdge, runMap }}>
      <div className="layout">
        <${Sidebar} onAdd=${addAtCenter} />
        <main className=${'canvas tool-' + tool.split(':')[0]} ref=${wrapper}>
          <${BoardTools} tool=${tool} setTool=${setTool} pen=${pen} setPen=${setPen} onImage=${() => pickImage()} />
          ${tool === 'pen' && html`<${PenOverlay} pen=${pen} screenToFlowPosition=${screenToFlowPosition}
              onStroke=${(n) => setNodes((nds) => nds.concat(n))} />`}
          <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" ref=${imageInput} style=${{ display: 'none' }}
                 onChange=${(e) => { insertImage(e.target.files[0], imagePos.current); e.target.value = ''; }} />
          <${ReactFlow}
            nodes=${nodes} edges=${edges}
            onNodesChange=${onNodesChange} onEdgesChange=${onEdgesChange}
            onConnect=${onConnect} onDrop=${onDrop} onDragOver=${onDragOver}
            onReconnect=${onReconnect} reconnectRadius=${14}
            onNodeClick=${(e, n) => (tool !== 'select' && tool !== 'pen' ? onPaneClick(e) : setSelected({ type: 'node', id: n.id }))}
            onEdgeClick=${(_, e) => setSelected({ type: 'edge', id: e.id })}
            onPaneClick=${onPaneClick}
            onNodeDragStart=${onNodeDragStart} onNodeDrag=${onNodeDrag} onNodeDragStop=${() => { frameDrag.current = null; }}
            elevateNodesOnSelect=${false}
            onNodesDelete=${() => setSelected(null)} onEdgesDelete=${() => setSelected(null)}
            onMoveEnd=${() => loaded && save()}
            nodeTypes=${nodeTypes} edgeTypes=${edgeTypes}
            connectionMode=${ConnectionMode.Loose}
            defaultEdgeOptions=${{ type: 'status' }}
            connectionLineStyle=${{ stroke: '#6366f1', strokeWidth: 2 }}
            deleteKeyCode=${['Delete', 'Backspace']}
            snapToGrid=${true} snapGrid=${[10, 10]}
            proOptions=${{ hideAttribution: true }}
          >
            <${Background} gap=${20} size=${1.2} color="#cbd5e1" />
            <${Controls} position="bottom-left" />
            <${MiniMap} pannable zoomable nodeColor=${(n) => (n.type === 'device' ? colorFor(n.data.kind, n.data) : boardMiniColor(n))} position="bottom-right" />
            <${Panel} position="top-left" className="toolbar">
              <span className=${'ws ' + (wsOnline ? 'on' : 'off')} title="Conexão com o servidor Python"></span>
              <span className="pill green">${counts.online} online</span>
              ${counts.warning > 0 && html`<span className="pill amber">${counts.warning} atenção</span>`}
              <span className="pill red">${counts.offline} offline</span>
              ${run?.paused > 0 && html`<span className="pill slate" title="Monitoramento contínuo pausado durante a execução">⏸ pausado</span>`}
              <div className="sep"></div>
              <button className="btn run" onClick=${runFlow} disabled=${!!run} title="Executa todas as conexões do fluxo, na ordem das setas">
                <${Play} size=${14} fill="currentColor" /> Executar fluxo</button>
              <div className="sep"></div>
              <button className="btn" onClick=${exportJson}><${Download} size=${14} /> Exportar</button>
              <button className="btn" onClick=${() => fileInput.current.click()}><${Upload} size=${14} /> Importar</button>
              <button className="btn" onClick=${clearAll}><${Trash2} size=${14} /> Limpar</button>
              <input type="file" accept=".json" ref=${fileInput} style=${{ display: 'none' }} onChange=${importJson} />
            <//>
            ${run && html`<${Panel} position="top-right">
              <${RunPanel} run=${run} edges=${edges} nodes=${nodes} onOk=${finishRun}
                onStop=${() => { cancelRun.current = true; }} onSelect=${selectEdge} />
            <//>`}
            ${tool !== 'select' && html`<${Panel} position="bottom-center" className="tool-hint">
              ${tool === 'pen' ? 'Desenhe na tela · Esc para sair da caneta' : tool === 'image' ? 'Escolha a imagem' : 'Clique na tela para inserir · Esc cancela'}
            <//>`}
            ${loaded && nodes.length === 0 && html`
              <${Panel} position="top-center" className="empty">
                <${Plus} size=${16} /> Arraste um ícone da barra lateral para começar
              <//>`}
          <//>
        </main>
        ${selNode?.type === 'device' && html`<${NodePanel} key=${selNode.id} node=${selNode}
            onChange=${(p) => updateNode(selNode.id, p)} onDelete=${() => deleteNode(selNode.id)}
            onResizable=${(on) => setNodeResizable(selNode.id, on)}
            onDuplicate=${() => duplicateNode(selNode)} onClose=${() => setSelected(null)} />`}
        ${selEdge && html`<${EdgePanel} key=${selEdge.id} edge=${selEdge} nodes=${nodes} result=${results[selEdge.id]}
            onChange=${(p) => updateEdge(selEdge.id, p)} onTest=${() => testEdge(selEdge)}
            onDelete=${() => deleteEdge(selEdge.id)} onClose=${() => setSelected(null)} />`}
      </div>
    <//>`;
}

createRoot(document.getElementById('root')).render(html`<${ReactFlowProvider}><${Flow} /><//>`);
