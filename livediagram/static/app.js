import React, { useState, useCallback, useEffect, useMemo, useRef, useContext, createContext } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, Panel, Handle, Position,
  BaseEdge, EdgeLabelRenderer, getBezierPath, getStraightPath, getSmoothStepPath, addEdge, useNodesState, useEdgesState,
  useReactFlow, ConnectionMode, NodeResizer, reconnectEdge, SelectionMode, BackgroundVariant, useViewport,
} from '@xyflow/react';
import { Search, Download, Upload, Trash2, Play, X, Copy, Activity, Plus, Eye, EyeOff, Square, Terminal, KeyRound, RefreshCw, GitBranch, ImagePlus, Zap, Check, MessageCircle, RotateCcw, Clock, ChevronDown, ChevronRight, CalendarClock, Menu, MoreVertical, Minus, Maximize, Map as MapIcon, Pencil, Home, RadioTower, Link2, AlignCenterVertical, Scaling, Share2, FolderOpen, FolderArchive } from 'lucide-react';
import htm from 'htm';
import { KINDS, SIDEBAR, colorFor, suggestCheck, LANGUAGE_ABBR, isPython, isJavaScript, isCode, isPostgres, isRunnable, isRepository, isStore, storageBackend, STORAGE_TECHS, TRIGGER_KINDS } from './catalog.js';

const BOARD_ID = decodeURIComponent(location.pathname.split('/')[2] || '');
import { boardNodeTypes, createBoardNode, boardMiniColor, BoardTools, PenOverlay } from './board.js';
import { initials, avatarColor, Modal, apiSend, PasswordModal, UsersModal, UserMenu, ShareModal, PresenceStack, ROLE_LABEL } from './account.js';
import { BoardSidebar } from './sidebar.js';

const html = htm.bind(React.createElement);

// Sessão expirada ou sem login → volta para a tela de login
const _fetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  const r = await _fetch(...args);
  if (r.status === 401 && !String(args[0]).includes('/api/auth/')) location.href = '/login';
  return r;
};
const StatusCtx = createContext({ results: {}, nodeStatus: {}, selectEdge: () => {} });
// Chamada ao servidor Python. Se ele não responder, explica o que fazer (em vez de "Failed to fetch").
const postJson = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  .catch(() => { throw new Error('Sem resposta do servidor Python. Veja o terminal onde o "python app.py" está rodando: ele pode ter parado ou mostrado um erro. Rode de novo e recarregue a página.'); })
  .then(async (r) => {
    const txt = await r.text();
    try { return JSON.parse(txt); } catch { throw new Error(`O servidor respondeu ${r.status} sem JSON: ${txt.slice(0, 200)}`); }
  });

const STATUS_COLORS = {
  online: '#22c55e', warning: '#f59e0b', offline: '#ef4444', error: '#ef4444',
  pending: '#94a3b8', idle: '#94a3b8', running: '#6366f1',
};
const STATUS_TEXT = {
  online: 'Online', warning: 'Atenção', offline: 'Offline', error: 'Erro',
  pending: 'Testando…', idle: 'Sem monitoramento', running: 'Executando…',
};

const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 56]).join('');
const uid = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

// ---------------------------------------------------------------------------
// Colaboração em tempo real: cada aba envia só o que mudou (nós/conexões) e
// recebe as alterações dos outros. Mesma base é usada pelo desfazer/refazer.
// ---------------------------------------------------------------------------
const CLIENT_ID = uid('tab');
// JSON com chaves em ordem (para comparar elementos sem falso "mudou")
const stableStr = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.keys(x).sort().reduce((o, k) => { o[k] = x[k]; return o; }, {}) : x));
// campos que são só da tela de quem está mexendo (seleção, arrasto, medida)
const cleanEl = ({ selected: _s, dragging: _d, measured: _m, resizing: _r, ...rest }) => rest;
const elStr = (x) => stableStr(cleanEl(x));
const syncable = (n) => !(n.type === 'comment' && !(n.data?.messages || []).length);   // comentário ainda vazio fica só local
const mapOf = (nds, eds) => ({ n: new Map(nds.filter(syncable).map((x) => [x.id, elStr(x)])), e: new Map(eds.map((x) => [x.id, elStr(x)])) });
function changesBetween(a, b) {
  const out = { n: [], e: [] };
  let any = false;
  for (const k of ['n', 'e']) {
    for (const id of new Set([...a[k].keys(), ...b[k].keys()])) {
      const x = a[k].get(id) ?? null, y = b[k].get(id) ?? null;
      if (x !== y) { out[k].push([id, x, y]); any = true; }
    }
  }
  return any ? out : null;
}
// aplica uma lista de [id, antes, depois] (idx 1 = antes / desfazer, 2 = depois / refazer)
function applyEls(list, changes, idx) {
  const next = list.slice();
  for (const ch of changes) {
    const i = next.findIndex((x) => x.id === ch[0]);
    if (ch[idx] === null) { if (i >= 0) next.splice(i, 1); continue; }
    const obj = JSON.parse(ch[idx]);
    if (i >= 0) next[i] = { ...obj, measured: next[i].measured, selected: next[i].selected }; else next.push(obj);
  }
  return next;
}
// aplica a alteração recebida de outra pessoa (preserva seleção/medida locais)
function mergeRemote(list, part) {
  if (!part) return list;
  const del = new Set(part.del || []);
  const next = list.filter((x) => !del.has(x.id));
  const idx = new Map(next.map((x, i) => [x.id, i]));
  for (const it of part.put || []) {
    const i = idx.get(it.id);
    if (i !== undefined) { const old = next[i]; next[i] = { ...it, selected: old.selected, measured: old.measured, dragging: old.dragging }; }
    else { idx.set(it.id, next.length); next.push(it); }
  }
  return next;
}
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
const testedNodeId = (e) => (e?.data?.check?.testNode === 'source' ? e.source : e.target);
const isMonitored = (edge) => !!edge?.data?.check?.enabled && (edge.data.check.type || 'none') !== 'none';

// Nós anteriores (seguindo as setas ao contrário), do mais próximo ao mais distante
function upstreamNodes(nodeId, nodes, edges, includeSelf = false) {
  const order = [], seen = new Set([nodeId]), queue = [nodeId];
  while (queue.length) {
    const cur = queue.shift();
    if (cur !== nodeId || includeSelf) order.push(cur);
    for (const e of edges) if (e.target === cur && !seen.has(e.source)) { seen.add(e.source); queue.push(e.source); }
  }
  return order.map((id) => nodes.find((n) => n.id === id)).filter((n) => n?.type === 'device');
}
// URL padrão de um nó de API (mesma regra do servidor): Endpoint de health completo ou URL + health
const cleanUrl = (v) => { const t = (v || '').trim(); return /\s|^curl/i.test(t) ? (t.match(/https?:\/\/[^\s'"]+/) || [t])[0] : t; };
function nodeUrlHint(d = {}) {
  const base = cleanUrl(d.url), health = cleanUrl(d.healthPath);
  if (health.includes('://')) return health;
  if (base.includes('://')) return base.replace(/\/$/, '') + health;
  return '';
}
// API de login/autenticação (pelo nome ou URL) → fornece {{token}} automaticamente
const AUTH_RE = /auth|login|logon|token|oauth|sign-?in|sso|autentic|sess/i;
const looksLikeAuth = (d = {}) => AUTH_RE.test(`${d.label || ''} ${d.url || ''}`);
// Variáveis que um nó disponibiliza para os próximos
function producedVars(node) {
  const d = node?.data || {};
  if (isCode(d)) return ['(output do código)'];
  if (isPostgres(d)) return ['(colunas da 1ª linha)', 'rowcount'];
  if (isRepository(d)) return ['arquivo', 'arquivos', 'pasta', 'total_arquivos'];
  if (!HTTP_KINDS.includes(d.kind)) return [];
  const names = (d.extract || []).map((r) => (r.name || '').trim()).filter(Boolean);
  if (d.autoToken !== false && looksLikeAuth(d) && !names.includes('token')) names.unshift('token');
  return names;
}

// ============================================================================
// Nó (ícone no diagrama)
// ============================================================================
function DeviceNode({ id, data, selected }) {
  const { nodeStatus, nodeRun, triggers, remoteSel } = useContext(StatusCtx);
  const others = remoteSel?.[id];
  const step = nodeRun?.[id];
  const def = KINDS[data.kind] || KINDS.server;
  const trig = data.kind === 'schedule' ? triggers?.[id] : null;
  const color = colorFor(data.kind, data);
  const status = nodeStatus[id];
  const subtitle = trig ? (data.enabled ? `${trig.description} · próx. ${fmtTs(trig.nextRun)}` : `pausado · ${trig.description}`)
    : def.subtitle ? def.subtitle(data) : '';

  return html`
    <div className=${'device-node' + (selected ? ' selected' : '') + (data.resizable ? ' sized' : '') + (others ? ' remote-sel' : '')}
         style=${{ '--accent': color, '--remote': others?.[0]?.color }}>
      ${others && html`<span className="remote-tag" style=${{ background: others[0].color }}>${others.map((o) => o.name).join(', ')}</span>`}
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
      ${step && html`<span className=${'node-step-badge' + (step.state === 'running' ? ' running' : '')}
          title=${step.result?.label || 'Na fila'}
          style=${{ background: STATUS_COLORS[step.state === 'done' ? step.result.status : step.state === 'running' ? 'running' : 'pending'] }}>
          ${step.index + 1}</span>`}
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
  const { results, selectEdge, runMap, readOnly } = useContext(StatusCtx);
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
    if (readOnly) { selectEdge(id); return; }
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

// ============================================================================
// Condição (SE): texto/imagem que só aparece no "Executar fluxo" se a regra for verdadeira
// ============================================================================
const COND_FIELDS = [
  ['code', 'Código HTTP (200, 401…)'],
  ['status', 'Status (ok / atenção / falha)'],
  ['response', 'Resposta do servidor (texto)'],
  ['label', 'Resultado exibido na linha'],
];
const COND_OPS = [
  ['eq', 'igual a'], ['ne', 'diferente de'],
  ['gt', 'maior que'], ['gte', 'maior ou igual a'], ['lt', 'menor que'], ['lte', 'menor ou igual a'],
  ['like', 'like (contém)'], ['notlike', 'not like (não contém)'],
];
const OP_SYMBOL = { eq: '=', ne: '≠', gt: '>', gte: '≥', lt: '<', lte: '≤', like: 'like', notlike: 'not like' };
const STATUS_WORD = { online: 'ok', warning: 'atenção', offline: 'falha', error: 'falha' };
// sem acento e minúsculo: "Atenção" → "atencao"
const norm = (v) => String(v ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

function fieldValue(result, field) {
  if (!result) return undefined;
  if (field === 'code') return result.code ?? '';
  if (field === 'status') return STATUS_WORD[result.status] || result.status || '';
  if (field === 'response') return result.response ?? result.stdout ?? '';
  return result.label || '';
}

// "200"  "200,201"  "2xx"  → compara; like aceita % e _ (SQL) ou só um trecho
function compare(actual, op, expected) {
  const a = norm(actual), e = norm(expected);
  const isNum = (x) => x !== '' && !isNaN(Number(x));
  if (op === 'like' || op === 'notlike') {
    let hit;
    if (/[%_]/.test(e)) {
      const re = new RegExp('^' + e.split('').map((c) => (c === '%' ? '.*' : c === '_' ? '.' : c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('') + '$', 's');
      hit = re.test(a);
    } else hit = a.includes(e);
    return op === 'like' ? hit : !hit;
  }
  if (op === 'eq' || op === 'ne') {
    const opts = e.split(',').map((x) => x.trim()).filter(Boolean);
    const hit = opts.some((x) => (/^\dxx$/.test(x) ? a.length === 3 && a[0] === x[0]
      : isNum(a) && isNum(x) ? Number(a) === Number(x) : a === x));
    return op === 'eq' ? hit : !hit;
  }
  if (!isNum(a) || !isNum(e)) return false;
  const x = Number(a), y = Number(e);
  return op === 'gt' ? x > y : op === 'gte' ? x >= y : op === 'lt' ? x < y : x <= y;
}

// null = ainda sem resultado (nó não executou) · true/false = regra avaliada
function evalCondition(data, getResult) {
  const rules = (data.rules || []).filter((r) => r.node);
  if (!rules.length) return { ok: null, parts: [] };
  const parts = rules.map((r) => {
    const res = getResult(r.node);
    if (!res) return { rule: r, ok: null };
    const actual = fieldValue(res, r.field || 'code');
    return { rule: r, actual, ok: compare(actual, r.op || 'eq', r.value ?? '') };
  });
  const any = data.join === 'or';
  if (any && parts.some((x) => x.ok === true)) return { ok: true, parts };
  if (!any && parts.some((x) => x.ok === false)) return { ok: false, parts };
  if (parts.some((x) => x.ok === null)) return { ok: null, parts };
  return { ok: any ? false : true, parts };
}

// O elemento aparece? (regra avaliada × "mostrar quando verdadeira/falsa")
function condVisible(data, getResult) {
  const { ok } = evalCondition(data, getResult);
  if (ok === null) return null;
  return data.showWhen === 'false' ? !ok : ok;
}

function ruleText(r, nodes) {
  const n = nodes.find((x) => x.id === r.node);
  const field = { code: 'código', status: 'status', response: 'resposta', label: 'resultado' }[r.field || 'code'];
  return `${n ? nodeName(n) : '?'} · ${field} ${OP_SYMBOL[r.op || 'eq']} ${r.value ?? ''}`;
}

function ConditionContent({ data }) {
  if (data.content === 'image') {
    return data.src ? html`<img src=${data.src} draggable="false" alt="" />`
      : html`<div className="cond-empty"><${ImagePlus} size=${22} /> escolha a imagem</div>`;
  }
  return html`<div className="cond-text" style=${{ color: data.textColor || '#0f172a', background: data.bg || 'transparent', fontSize: Number(data.fontSize) || 18 }}>
    ${data.text || 'Mensagem'}</div>`;
}

function ConditionNode({ data, selected }) {
  const { runActive, runResultFor, allNodes } = useContext(StatusCtx);
  if (runActive) {
    // durante o Executar fluxo: só aparece se a regra for verdadeira
    const show = condVisible(data, runResultFor);
    return html`<div className=${'cond-node ' + (show ? 'cond-show' : 'cond-hidden')}>
      ${show && html`<${ConditionContent} data=${data} />`}</div>`;
  }
  const rules = (data.rules || []).filter((r) => r.node);
  return html`
    <div className=${'cond-node cond-edit' + (selected ? ' selected' : '')}>
      <${NodeResizer} isVisible=${selected} keepAspectRatio=${data.content === 'image'} minWidth=${40} minHeight=${30} color="#7c3aed" />
      <div className="cond-badge" title="Fica oculto. Só aparece ao clicar em Executar fluxo, se a regra for verdadeira.">
        <${GitBranch} size=${11} />
        <span className="cb-short">SE <b className=${data.showWhen === 'false' ? 'when-false' : 'when-true'}>${data.showWhen === 'false' ? '✗ FALSO' : '✓ VERDADEIRO'}</b></span>
        <span className="cb-full">SE ${rules.length ? rules.map((r) => ruleText(r, allNodes)).join(data.join === 'or' ? ' OU ' : ' E ') : '(defina a regra)'}
        <b className=${data.showWhen === 'false' ? 'when-false' : 'when-true'}> → mostra se ${data.showWhen === 'false' ? 'FALSO' : 'VERDADEIRO'}</b></span>
      </div>
      <div className="cond-ghost"><${ConditionContent} data=${data} /></div>
      <div className="cond-foot"><${Zap} size=${10} /> só no Executar fluxo</div>
    </div>`;
}

// ============================================================================
// Comentário (estilo Miro): alfinete no quadro com conversa, responder e resolver
// ============================================================================
const fmtWhen = (ts) => {
  const d = new Date(ts), now = new Date();
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? `hoje ${time}` : `${d.toLocaleDateString('pt-BR')} ${time}`;
};

function CommentNode({ id, data, selected }) {
  const { setNodes } = useReactFlow();
  const { me } = useContext(StatusCtx);
  const [text, setText] = useState('');
  const [author, setAuthor] = useState(() => { try { return localStorage.getItem('ld-author') || ''; } catch { return ''; } });
  useEffect(() => { if (!author && me?.name) setAuthor(me.name); }, [me?.name]);
  const listRef = useRef(null);
  const msgs = data.messages || [];
  const update = (patch) => setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)));
  const remove = () => setNodes((nds) => nds.filter((n) => n.id !== id));
  const send = () => {
    const t = text.trim();
    if (!t) return;
    const a = (me?.name || author).trim() || 'Anônimo';
    try { localStorage.setItem('ld-author', a); } catch { /* sem storage */ }
    update({ messages: [...msgs, { author: a, text: t, at: Date.now() }], resolved: false });
    setText('');
  };
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight; }, [msgs.length, selected]);
  const first = msgs[0];
  return html`
    <div className=${'comment-node' + (data.resolved ? ' resolved' : '') + (selected ? ' open' : '')}>
      <div className="comment-pin" style=${{ background: data.resolved ? '#94a3b8' : first ? avatarColor(first.author) : '#fbbf24' }}
           title=${first ? `${first.author}: ${first.text}` : 'Novo comentário'}>
        ${data.resolved ? html`<${Check} size=${16} color="white" />` : first ? initials(first.author) : html`<${MessageCircle} size=${15} color="white" />`}
        ${msgs.length > 1 && html`<span className="comment-count">${msgs.length}</span>`}
      </div>
      ${selected && html`<div className="comment-thread nodrag nopan nowheel" onPointerDown=${(e) => e.stopPropagation()}>
        <div className="ct-head">
          <${MessageCircle} size=${14} /> <b>Comentário</b>${data.resolved && html`<span className="ct-resolved">resolvido</span>`}
          ${msgs.length > 0 && html`<button type="button" className="ct-btn" title=${data.resolved ? 'Reabrir' : 'Marcar como resolvido'}
              onClick=${() => update({ resolved: !data.resolved })}>${data.resolved ? html`<${RotateCcw} size=${14} />` : html`<${Check} size=${14} />`}</button>`}
          <button type="button" className="ct-btn" title="Excluir comentário" onClick=${remove}><${Trash2} size=${14} /></button>
        </div>
        ${msgs.length > 0 && html`<div className="ct-list" ref=${listRef}>
          ${msgs.map((m, i) => html`<div key=${i} className="ct-msg">
            <span className="ct-avatar" style=${{ background: avatarColor(m.author) }}>${initials(m.author)}</span>
            <div className="ct-body">
              <div className="ct-meta"><b>${m.author}</b> <span>${fmtWhen(m.at)}</span>
                <button type="button" className="ct-del" title="Apagar mensagem"
                  onClick=${() => update({ messages: msgs.filter((_, j) => j !== i) })}><${X} size=${11} /></button></div>
              <div className="ct-text">${m.text}</div>
            </div>
          </div>`)}
        </div>`}
        <div className="ct-new">
          ${!me && html`<input className="ct-author" placeholder="Seu nome" value=${author} onChange=${(e) => setAuthor(e.target.value)} />`}
          <textarea rows="2" autoFocus=${!msgs.length} placeholder=${msgs.length ? 'Responder…  (Ctrl+Enter envia)' : 'Escreva um comentário…  (Ctrl+Enter envia)'}
            value=${text} onChange=${(e) => setText(e.target.value)}
            onKeyDown=${(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } }} />
          <button type="button" className="btn primary" disabled=${!text.trim()} onClick=${send}>${msgs.length ? 'Responder' : 'Comentar'}</button>
        </div>
      </div>`}
    </div>`;
}

// ============================================================================
// Guias de alinhamento (estilo Miro): ao arrastar um elemento, mostra linhas
// tracejadas quando bordas ou centro ficam alinhados com outro e "gruda" nele.
// ============================================================================
const nodeBox = (n, pos) => {
  const x = (pos || n.position).x, y = (pos || n.position).y;
  const w = n.measured?.width ?? n.width ?? 0, h = n.measured?.height ?? n.height ?? 0;
  return { l: x, r: x + w, cx: x + w / 2, t: y, b: y + h, cy: y + h / 2, w, h };
};
// ---------------------------------------------------------------------------
// Distância igual (como no Miro): ao arrastar, se o espaço até o vizinho fica igual a outro
// espaço da mesma linha/coluna, encaixa e mostra as barrinhas |——| em cada espaço igual.
// ---------------------------------------------------------------------------
const overlapLen = (a1, a2, b1, b2) => Math.min(a2, b2) - Math.max(a1, b1);
function spacingAxis(a, boxes, limit, H) {
  // H = true: espaços na horizontal (mesma linha). Nomes genéricos: lo/hi = esquerda/direita ou topo/base
  const lo = (b) => (H ? b.l : b.t), hi = (b) => (H ? b.r : b.b), c = (b) => (H ? b.cx : b.cy);
  const plo = (b) => (H ? b.t : b.l), phi = (b) => (H ? b.b : b.r);     // eixo perpendicular
  const size = H ? a.w : a.h;
  const sameRow = (x, y) => overlapLen(plo(x), phi(x), plo(y), phi(y)) > 0;
  const row = boxes.filter((b) => sameRow(a, b));
  const before = (x, pool) => pool.filter((b) => c(b) < c(x) && hi(b) <= lo(x) + limit && b !== x)
    .reduce((best, b) => (!best || hi(b) > hi(best) ? b : best), null);
  const after = (x, pool) => pool.filter((b) => c(b) > c(x) && lo(b) >= hi(x) - limit && b !== x)
    .reduce((best, b) => (!best || lo(b) < lo(best) ? b : best), null);
  const L = before(a, row), R = after(a, row);
  const LL = L && before(L, boxes.filter((b) => sameRow(L, b))), RR = R && after(R, boxes.filter((b) => sameRow(R, b)));
  const cands = [];
  if (L && R && lo(R) - hi(L) > size) {                       // no meio de dois: espaços iguais dos dois lados
    const at = (hi(L) + lo(R) - size) / 2;
    cands.push({ at, pairs: [[L, 'A'], ['A', R]] });
  }
  if (L && LL && lo(L) - hi(LL) > 1) {                         // mesmo espaço que já existe à esquerda/acima
    cands.push({ at: hi(L) + (lo(L) - hi(LL)), pairs: [[LL, L], [L, 'A']] });
  }
  if (R && RR && lo(RR) - hi(R) > 1) {                         // mesmo espaço que já existe à direita/abaixo
    cands.push({ at: lo(R) - (lo(RR) - hi(R)) - size, pairs: [['A', R], [R, RR]] });
  }
  let best = null;
  for (const k of cands) {
    const d = Math.abs(k.at - lo(a));
    if (d < limit && (!best || d < best.d)) best = { ...k, d, shift: k.at - lo(a) };
  }
  return best;
}
function spacingBars(pairs, a, H) {
  return pairs.map(([p, q]) => {
    const P = p === 'A' ? a : p, Q = q === 'A' ? a : q;
    if (H) {
      const y = (Math.max(P.t, Q.t) + Math.min(P.b, Q.b)) / 2;
      return { h: true, x1: P.r, x2: Q.l, y };
    }
    const x = (Math.max(P.l, Q.l) + Math.min(P.r, Q.r)) / 2;
    return { h: false, y1: P.b, y2: Q.t, x };
  });
}

function alignGuides(change, nodes, zoom) {
  const node = nodes.find((n) => n.id === change.id);
  if (!node || !change.position) return null;
  const a = nodeBox(node, change.position);
  const limit = 6 / Math.max(zoom, 0.05);            // 6 px na tela, em qualquer zoom
  let bestV = { d: limit, x: null, shift: 0, kind: '' }, bestH = { d: limit, y: null, shift: 0, kind: '' };
  const visible = (n) => n.id !== node.id && !n.selected && !n.hidden && n.type !== 'comment' && n.type !== 'draw';
  const boxes = [];
  for (const n of nodes) {
    if (!visible(n)) continue;
    const b = nodeBox(n);
    if (!b.w || !b.h) continue;
    // linhas verticais (x): bordas e centro
    for (const [ax, kind] of [[a.l, 'l'], [a.cx, 'cx'], [a.r, 'r']]) {
      for (const bx of (kind === 'cx' ? [b.cx] : [b.l, b.r])) {
        const d = Math.abs(ax - bx);
        if (d < bestV.d) bestV = { d, x: bx, shift: bx - ax, kind };
      }
    }
    // linhas horizontais (y)
    for (const [ay, kind] of [[a.t, 't'], [a.cy, 'cy'], [a.b, 'b']]) {
      for (const by of (kind === 'cy' ? [b.cy] : [b.t, b.b])) {
        const d = Math.abs(ay - by);
        if (d < bestH.d) bestH = { d, y: by, shift: by - ay, kind };
      }
    }
    if (n.type !== 'frame') boxes.push(b);            // frame contém os outros: não entra na distância
  }
  // 1) alinhamento decide primeiro o eixo perpendicular; 2) distância igual no outro eixo
  let dx = bestV.x !== null ? bestV.shift : 0, dy = bestH.y !== null ? bestH.shift : 0;
  let v = bestV.x, h = bestH.y;
  const moved = () => nodeBox(node, { x: change.position.x + dx, y: change.position.y + dy });
  const sx = spacingAxis(moved(), boxes, limit, true);
  if (sx && (v === null || Math.abs(sx.shift) <= Math.abs(bestV.shift) + 0.5)) { dx += sx.shift - (v !== null ? bestV.shift : 0); v = null; }
  const sy = spacingAxis(moved(), boxes, limit, false);
  if (sy && (h === null || Math.abs(sy.shift) <= Math.abs(bestH.shift) + 0.5)) { dy += sy.shift - (h !== null ? bestH.shift : 0); h = null; }
  const fin = moved();
  const bars = [...(sx && v === null ? spacingBars(sx.pairs, fin, true) : []), ...(sy && h === null ? spacingBars(sy.pairs, fin, false) : [])];
  return { v, h, bars, position: { x: change.position.x + dx, y: change.position.y + dy } };
}

function GuideLines({ v, h, bars }) {
  const { x, y, zoom } = useViewport();
  if (v === null && h === null && !bars?.length) return null;
  const T = 5;                                          // meia altura do tracinho das pontas
  return html`<svg className="guide-lines">
    ${v !== null && html`<line x1=${v * zoom + x} x2=${v * zoom + x} y1="0" y2="100%" />`}
    ${h !== null && html`<line y1=${h * zoom + y} y2=${h * zoom + y} x1="0" x2="100%" />`}
    ${(bars || []).map((b, i) => {
      if (b.h) {
        const x1 = b.x1 * zoom + x, x2 = b.x2 * zoom + x, yy = b.y * zoom + y;
        return html`<g key=${i} className="dist-bar"><line x1=${x1} x2=${x2} y1=${yy} y2=${yy} />
          <line x1=${x1} x2=${x1} y1=${yy - T} y2=${yy + T} /><line x1=${x2} x2=${x2} y1=${yy - T} y2=${yy + T} /></g>`;
      }
      const y1 = b.y1 * zoom + y, y2 = b.y2 * zoom + y, xx = b.x * zoom + x;
      return html`<g key=${i} className="dist-bar"><line y1=${y1} y2=${y2} x1=${xx} x2=${xx} />
        <line y1=${y1} y2=${y1} x1=${xx - T} x2=${xx + T} /><line y1=${y2} y2=${y2} x1=${xx - T} x2=${xx + T} /></g>`;
    })}
  </svg>`;
}

const nodeTypes = { device: DeviceNode, condition: ConditionNode, comment: CommentNode, ...boardNodeTypes };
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
function ToolsFlyout({ onAdd, onClose }) {
  const [q, setQ] = useState('');
  const query = q.trim().toLowerCase();
  const inputRef = useRef(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const onDragStart = (e, item) => {
    e.dataTransfer.setData('application/livediagram', JSON.stringify(item));
    e.dataTransfer.effectAllowed = 'move';
  };
  return html`
    <aside className="tools-flyout nodrag nopan nowheel">
      <div className="tf-head"><b>Ferramentas</b>
        <button className="icon-btn" onClick=${onClose} title="Fechar (Esc)"><${X} size=${16} /></button></div>
      <label className="search">
        <${Search} size=${15} />
        <input ref=${inputRef} placeholder="Buscar componente…" value=${q} onInput=${(e) => setQ(e.target.value)} />
      </label>
      <div className="palette">
        ${SIDEBAR.map((group) => {
          const items = group.items.filter((it) => {
            const name = (it.label || KINDS[it.kind].name).toLowerCase();
            return !query || name.includes(query) || KINDS[it.kind].name.toLowerCase().includes(query) || group.title.toLowerCase().includes(query);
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
    </aside>`;
}

// ============================================================================
// Cartões flutuantes do quadro (estilo Miro): nome do quadro e zoom
// ============================================================================
// Cursores das outras pessoas com o quadro aberto (posição no diagrama → tela)
function CursorsLayer({ cursors }) {
  const { x: vx, y: vy, zoom } = useViewport();
  const list = Object.entries(cursors).filter(([, c]) => c.x != null && c.y != null);
  if (!list.length) return null;
  return html`<div className="cursors-layer">
    ${list.map(([cid, c]) => html`<div key=${cid} className="remote-cursor"
        style=${{ transform: `translate(${c.x * zoom + vx}px, ${c.y * zoom + vy}px)`, '--c': avatarColor(c.name) }}>
      <svg width="18" height="20" viewBox="0 0 18 20"><path d="M1 1 L1 16 L5.5 12 L8.5 19 L11 18 L8 11 L14 11 Z" fill="var(--c)" stroke="white" strokeWidth="1.5" strokeLinejoin="round" /></svg>
      <span>${(c.name || '').split(' ')[0]}</span>
    </div>`)}
  </div>`;
}

function BoardHeader({ board, onRename, onAction, canEdit, sideOpen, onSide }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(board?.name || '');
  const [menu, setMenu] = useState(false);
  const ref = useRef(null);
  useEffect(() => { setName(board?.name || ''); }, [board?.name]);
  useEffect(() => {
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setMenu(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);
  const commit = () => { setEditing(false); if (name.trim() && name.trim() !== board?.name) onRename(name.trim()); else setName(board?.name || ''); };
  const item = (id, icon, label, danger) => html`<button className=${danger ? 'danger' : ''} onClick=${() => { setMenu(false); onAction(id); }}>${icon} ${label}</button>`;
  return html`<div className="board-card" ref=${ref}>
    ${!sideOpen && html`<${React.Fragment}>
      <button className="bc-btn" title="Mostrar a barra lateral" onClick=${onSide}><${Menu} size=${18} /></button>
      <a className="bc-logo" href="/" title="Live Diagram – voltar para o início">
        <span className="logo-mark"><${Activity} size=${15} color="white" strokeWidth=${2.6} /></span>
      </a>
      <span className="bc-sep"></span>
    <//>`}
    <span className="bc-board-icon" style=${{ background: board?.color || '#4f46e5' }}></span>
    ${editing
      ? html`<input className="bc-name-input" autoFocus value=${name} onChange=${(e) => setName(e.target.value)}
          onBlur=${commit} onKeyDown=${(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setName(board?.name || ''); setEditing(false); } }} />`
      : html`<span className="bc-name" title=${canEdit ? 'Clique para renomear' : ''} onClick=${() => canEdit && setEditing(true)}>${board?.name || 'Carregando…'}</span>`}
    ${board && !canEdit && html`<span className="ro-badge" title="Você pode ver o quadro e o status ao vivo, mas não alterar"><${Eye} size=${13} /> Somente visualização</span>`}
    ${board && board.access !== 'owner' && canEdit && board.owner && html`<span className="shared-badge" title=${`Quadro de ${board.owner}`}>de ${board.owner.split(' ')[0]}</span>`}
    <button className="bc-btn" title="Mais opções" onClick=${() => setMenu(!menu)}><${MoreVertical} size=${18} /></button>
    ${menu && html`<div className="bc-menu">
      ${item('share', html`<${Share2} size=${15} />`, 'Compartilhar')}
      ${canEdit && item('rename', html`<${Pencil} size=${15} />`, 'Renomear')}
      ${item('duplicate', html`<${Copy} size=${15} />`, 'Duplicar quadro (cópia sua)')}
      <span className="menu-sep"></span>
      ${item('export', html`<${Download} size=${15} />`, 'Exportar (.json)')}
      ${canEdit && item('import', html`<${Upload} size=${15} />`, 'Importar (.json)')}
      ${canEdit && item('clear', html`<${Trash2} size=${15} />`, 'Limpar quadro')}
      <span className="menu-sep"></span>
      ${item('home', html`<${Home} size=${15} />`, 'Voltar para o início')}
      ${['owner', 'admin'].includes(board?.access) && item('delete', html`<${Trash2} size=${15} />`, 'Excluir quadro', true)}
    </div>`}
  </div>`;
}

function ZoomBar({ showMap, setShowMap, snapGuides, setSnapGuides }) {
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  const { zoom } = useViewport();
  return html`<div className="zoom-card">
    <button className=${'zc-btn' + (showMap ? ' on' : '')} title=${showMap ? 'Ocultar minimapa' : 'Mostrar minimapa'} onClick=${() => setShowMap(!showMap)}><${MapIcon} size=${17} /></button>
    <button className=${'zc-btn' + (snapGuides ? ' on' : '')} title=${snapGuides ? 'Guias de alinhamento: ligadas (segure Alt para soltar livre)' : 'Guias de alinhamento: desligadas'}
      onClick=${() => setSnapGuides(!snapGuides)}><${AlignCenterVertical} size=${17} /></button>
    <button className="zc-btn" title="Ajustar à tela" onClick=${() => fitView({ padding: 0.15, duration: 300 })}><${Maximize} size=${17} /></button>
    <span className="zc-sep"></span>
    <button className="zc-btn" title="Diminuir zoom" onClick=${() => zoomOut({ duration: 150 })}><${Minus} size=${17} /></button>
    <span className="zc-val">${Math.round(zoom * 100)}%</span>
    <button className="zc-btn" title="Aumentar zoom" onClick=${() => zoomIn({ duration: 150 })}><${Plus} size=${17} /></button>
  </div>`;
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
  if (field.type === 'password') return html`<${Secret} value=${v} placeholder=${field.placeholder} onChange=${onChange} />`;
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

function RequestEditor({ value, onChange, inherited, methodOptions, upstream = [], urlHint }) {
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
      ${methodOptions && html`<label>URL da requisição
        <input value=${req.url || ''} placeholder=${urlHint ? `${urlHint} (padrão)` : 'https://api.empresa.com/users/login'}
          onChange=${(e) => set({ url: e.target.value })} /></label>`}
      ${bodyType === 'none' && (req.body || '').trim() && html`<div className="hint error">
        Há um body salvo, mas o formato está "Sem body": ele <b>não é enviado</b>.
        <button type="button" className="link-btn" onClick=${() => { set({ bodyType: 'json' }); setTab('body'); }}>Enviar como JSON</button></div>`}
      <div className="tabs">
        ${tabs.map(([k, l, on]) => html`<button key=${k} type="button" className=${'tab' + (tab === k ? ' active' : '')} onClick=${() => setTab(k)}>
          ${l}${on && html`<span className="tab-dot"></span>`}</button>`)}
      </div>

      ${tab === 'auth' && html`<div className="tab-body">
        <label>Tipo<${Select} value=${auth.type || 'none'} options=${AUTH_TYPES} onChange=${(v) => setAuth({ type: v })} /></label>
        ${auth.type === 'none' && inherited?.auth && html`<div className="hint">Usando a autenticação do nó de destino (${inherited.auth}).</div>`}
        ${auth.type === 'bearer' && html`<${TokenSource} auth=${auth} setAuth=${setAuth} upstream=${upstream} />`}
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
        <div className="hint">Ex.: <code>SOAPAction</code>, <code>Accept</code>, <code>X-Tenant</code>… Valores aceitam <code>{{token}}</code>.</div>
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

// Origem do token Bearer: digitado manualmente ou vindo de um nó anterior (ex.: API de autenticação)
function TokenSource({ auth, setAuth, upstream }) {
  const src = auth.tokenFrom || {};
  const fromNode = src.mode === 'node';
  const producers = upstream.filter((n) => producedVars(n).length);
  const setSrc = (patch) => setAuth({ tokenFrom: { mode: 'node', var: 'token', node: '', ...src, ...patch } });
  const chosen = producers.find((n) => n.id === src.node);
  const varOptions = chosen ? producedVars(chosen).filter((v) => !v.startsWith('(')) : [];
  return html`<${React.Fragment}>
    <label>Origem do token
      <${Select} value=${fromNode ? 'node' : 'manual'}
        options=${[['manual', 'Digitar manualmente'], ['node', 'Usar token de um nó anterior']]}
        onChange=${(v) => setAuth({ tokenFrom: v === 'node' ? { mode: 'node', var: src.var || 'token', node: src.node || producers[0]?.id || '' } : { mode: 'manual' } })} /></label>
    ${!fromNode && html`<${React.Fragment}>
      <label>Token<${Secret} value=${auth.token} placeholder="eyJhbGciOi…  ou  {{token}}" onChange=${(v) => setAuth({ token: v })} /></label>
      <div className="hint">Enviado como <code>Authorization: Bearer {token}</code> (o prefixo "Bearer" é opcional).</div>
    <//>`}
    ${fromNode && html`<${React.Fragment}>
      <div className="row">
        <label>Nó<${Select} value=${src.node || ''} onChange=${(v) => setSrc({ node: v })}
          options=${[['', 'Automático (mais próximo)'], ...producers.map((n) => [n.id, nodeName(n)])]} /></label>
        <label>Variável<input value=${src.var || 'token'} list="token-vars" onChange=${(e) => setSrc({ var: e.target.value })} />
          <datalist id="token-vars">${varOptions.map((v) => html`<option key=${v} value=${v} />`)}</datalist></label>
      </div>
      <div className="hint token-hint"><${KeyRound} size=${13} />
        ${producers.length
          ? html`<span>O token é obtido ${chosen ? html`de <b>${nodeName(chosen)}</b>` : 'do nó anterior mais próximo'} e reutilizado até expirar. Se ainda não houver token, o login é feito automaticamente antes desta chamada.</span>`
          : html`<span>Nenhum nó anterior gera token. Ligue a API de autenticação a esta com uma seta (Autenticação → esta API). Se o nome dela não tiver "auth"/"login"/"token", configure "Extrair campo da resposta" nela.</span>`}
      </div>
    <//>`}
  <//>`;
}

// Editor de código com Tab = 4 espaços e Ctrl+Enter para executar
function CodeEditor({ value, onChange, placeholder, onRun, rows = 12 }) {
  const onKeyDown = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && onRun) { e.preventDefault(); onRun(); return; }
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const el = e.target, start = el.selectionStart, end = el.selectionEnd, v = el.value;
    const next = v.slice(0, start) + '    ' + v.slice(end);
    onChange(next);
    requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = start + 4; });
  };
  const lines = (value || '').split('\n').length;
  return html`<div className="code-editor">
    <div className="code-gutter">${Array.from({ length: Math.max(lines, rows) }, (_, i) => html`<div key=${i}>${i + 1}</div>`)}</div>
    <textarea className="code" rows=${rows} spellCheck="false" wrap="off" value=${value || ''} placeholder=${placeholder}
      onChange=${(e) => onChange(e.target.value)} onKeyDown=${onKeyDown}
      onScroll=${(e) => { e.target.previousSibling.scrollTop = e.target.scrollTop; }} />
  </div>`;
}

// Saída de uma execução: stdout/stderr do Python, tabela do SQL, variáveis geradas
function RunOutput({ result }) {
  if (!result) return null;
  const vars = Object.entries(result.vars || {});
  return html`<div className="run-output">
    ${result.columns?.length > 0 && html`<div className="sql-table"><table>
      <thead><tr>${result.columns.map((c) => html`<th key=${c}>${c}</th>`)}</tr></thead>
      <tbody>${(result.rows || []).slice(0, 100).map((r, i) => html`<tr key=${i}>${r.map((v, j) => html`<td key=${j}>${v === null ? html`<i>null</i>` : typeof v === 'object' ? JSON.stringify(v) : String(v)}</td>`)}</tr>`)}</tbody>
    </table>${result.total > 100 && html`<div className="hint">Mostrando 100 de ${result.total} linhas.</div>`}</div>`}
    ${result.stdout && html`<div className="out-label">Saída (print)</div><pre className="out">${result.stdout}</pre>`}
    ${result.stderr && html`<div className="out-label error">Erros</div><pre className="out err">${result.stderr}</pre>`}
    ${vars.length > 0 && html`<div className="out-label">Variáveis para os próximos nós</div>
      <div className="vars">${vars.map(([k, v]) => html`<div key=${k}><code>{{${k}}}</code><span>${v}</span></div>`)}</div>`}
  </div>`;
}

const PY_PLACEHOLDER = `# Variáveis dos nós anteriores ficam em ctx
# ex.: token da API de autenticação
token = ctx.get("token")
print("token recebido:", (token or "")[:12], "...")

# o que você colocar em output fica disponível
# para os próximos nós como {{nome}}
output = {"status": "ok"}`;
const JS_PLACEHOLDER = `// Variáveis dos nós anteriores ficam em ctx
// ex.: token da API de autenticação
const token = ctx.token || "";
console.log("token recebido:", token.slice(0, 12), "...");

// pode usar await (ex.: fetch)
// const r = await fetch("https://api.exemplo.com/status");

// o que você colocar em output fica disponível
// para os próximos nós como {{nome}}
output = { status: "ok" };`;
const SQL_PLACEHOLDER = `SELECT id, nome, criado_em
FROM clientes
WHERE ativo = true
ORDER BY criado_em DESC
LIMIT 50;`;

// Resposta HTTP: status, URL chamada, corpo da resposta e token extraído
function HttpResult({ result }) {
  if (!result) return null;
  const color = STATUS_COLORS[result.status] || STATUS_COLORS.idle;
  let body = result.response || '';
  try { if (/^\s*[\[{]/.test(body)) body = JSON.stringify(JSON.parse(body), null, 2); } catch { /* corpo truncado */ }
  return html`<div className="result" style=${{ borderColor: color }}>
    <div className="result-head" style=${{ color }}>
      <span className="dot" style=${{ background: color }}></span>${STATUS_TEXT[result.status] || result.status} — ${result.label}
    </div>
    <div className="result-detail">${result.detail}</div>
    <${RunOutput} result=${result} />
    ${result.response !== undefined && html`<div className="out-label">Resposta do servidor</div>
      <pre className="out">${body || '(vazia)'}</pre>`}
    ${result.checked_at && html`<div className="result-time">${new Date(result.checked_at * 1000).toLocaleTimeString('pt-BR')}</div>`}
  </div>`;
}

// ============================================================================
// Gatilhos: Webhook (chamada externa) e Agendador (horário)
// ============================================================================
const DAY_LABELS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
const FLOW_STATUS = { online: '#16a34a', warning: '#d97706', error: '#dc2626', none: '#64748b' };
const fmtTs = (ts) => (ts ? new Date(ts * 1000).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—');
const TRIGGER_TARGETS = [['downstream', 'Executar os nós ligados depois dele'], ['flow', 'Executar o quadro inteiro']];

function FlowHistory({ history }) {
  const [open, setOpen] = useState(false);
  if (!history?.length) return null;
  return html`<${React.Fragment}>
    <button type="button" className="link-btn" onClick=${() => setOpen(!open)}>${open ? 'Ocultar histórico' : `Ver histórico (${history.length})`}</button>
    ${open && html`<div className="sched-hist">
      ${history.map((h, i) => html`<details key=${i}>
        <summary><span className="dot" style=${{ background: FLOW_STATUS[h.status] }}></span>${fmtTs(h.at)} · ${h.summary} · ${h.duration}s</summary>
        ${h.steps.map((x, j) => html`<div key=${j} className="hist-step" title=${x.detail}>
          <span className="dot" style=${{ background: STATUS_COLORS[x.status] || '#94a3b8' }}></span><b>${x.name}</b> <span>${x.label}</span></div>`)}
      </details>`)}
    </div>`}
  <//>`;
}

function ScheduleSection({ node, set, trigger, onRunNow, running }) {
  const d = node.data;
  const days = d.days || [];
  return html`<${React.Fragment}>
    <div className="section-title">Agendamento</div>
    <label className="switch"><input type="checkbox" checked=${!!d.enabled} onChange=${(e) => set('enabled')(e.target.checked)} />
      <span><b>${d.enabled ? 'Ativo' : 'Pausado'}</b> — ${d.enabled ? 'vai disparar sozinho' : 'ligue para começar a disparar'}</span></label>
    <label>Repetir</label>
    <${Segmented} value=${d.mode || 'weekly'} onChange=${set('mode')} options=${[
      ['interval', 'A cada X minutos/horas', html`<span className="seg-text">A cada</span>`],
      ['daily', 'Todo dia num horário', html`<span className="seg-text">Todo dia</span>`],
      ['weekly', 'Em dias da semana', html`<span className="seg-text">Dias da semana</span>`]]} />
    ${(d.mode || 'weekly') === 'interval' ? html`<div className="row">
        <label>A cada<input type="number" min="1" value=${d.every ?? 15} onChange=${(e) => set('every')(e.target.value)} /></label>
        <label>Unidade<${Select} value=${d.unit || 'min'} options=${[['min', 'minutos'], ['h', 'horas']]} onChange=${set('unit')} /></label>
      </div>`
      : html`<${React.Fragment}>
        ${(d.mode || 'weekly') === 'weekly' && html`<div className="day-chips">
          ${DAY_LABELS.map((dl, i) => html`<button key=${i} type="button" className=${'day-chip' + (days.includes(i) ? ' on' : '')}
            onClick=${() => set('days')(days.includes(i) ? days.filter((x) => x !== i) : [...days, i].sort())}>${dl}</button>`)}
        </div>`}
        <label>Horário<input type="time" value=${d.time || '08:00'} onChange=${(e) => set('time')(e.target.value)} /></label>
      <//>`}
    <label>Ao disparar<${Select} value=${d.target || 'downstream'} options=${TRIGGER_TARGETS} onChange=${set('target')} /></label>
    <div className="trigger-box">
      <div><span>Regra</span><b>${trigger?.description || '—'}</b></div>
      <div><span>Próxima execução</span><b>${d.enabled ? fmtTs(trigger?.nextRun) : 'pausado'}</b></div>
    </div>
    <button className="btn primary" onClick=${onRunNow} disabled=${running}>
      ${running ? html`<span className="spinner"></span> Executando…` : html`<${Play} size=${14} /> Executar agora`}</button>
    <div className="sched-note"><${Clock} size=${14} /><span>Roda no servidor enquanto o <code>python app.py</code> estiver aberto, mesmo com o navegador fechado.
      Ligue este nó com uma seta ao primeiro passo do fluxo.</span></div>
    <${FlowHistory} history=${trigger?.history} />
  <//>`;
}

function WebhookSection({ node, set, result, onTest, testing }) {
  const d = node.data;
  const url = `${location.origin}/hook/${d.hookToken || ''}`;
  const [copied, setCopied] = useState('');
  const copy = (txt, what) => { navigator.clipboard?.writeText(txt); setCopied(what); setTimeout(() => setCopied(''), 1500); };
  const curl = `curl -X POST "${url}" -H "Content-Type: application/json" -d '{"cliente": "MedSenior", "protocolo": "123"}'`;
  return html`<${React.Fragment}>
    <div className="section-title">Webhook</div>
    <label className="switch"><input type="checkbox" checked=${d.enabled !== false} onChange=${(e) => set('enabled')(e.target.checked)} />
      <span><b>${d.enabled !== false ? 'Ativo' : 'Desativado'}</b> — ${d.enabled !== false ? 'aceitando chamadas' : 'chamadas são recusadas'}</span></label>
    <label>URL do webhook
      <div className="copy-row"><input readOnly value=${url} onFocus=${(e) => e.target.select()} />
        <button type="button" className="btn" onClick=${() => copy(url, 'url')}>${copied === 'url' ? 'Copiado!' : html`<${Copy} size=${14} />`}</button></div></label>
    <div className="hint">Aceita GET, POST, PUT e PATCH. Não precisa de login: o código no fim da URL funciona como senha.
      <button type="button" className="link-btn" onClick=${() => confirm('Gerar uma URL nova? A atual para de funcionar.') && set('hookToken')(newToken())}>Gerar nova URL</button></div>
    <label>Ao receber<${Select} value=${d.onReceive || 'downstream'} onChange=${set('onReceive')}
      options=${[...TRIGGER_TARGETS, ['none', 'Só guardar os dados (não executar)']]} /></label>
    <label className="switch"><input type="checkbox" checked=${!!d.waitResult} onChange=${(e) => set('waitResult')(e.target.checked)} />
      <span>Responder só depois de executar (devolve o resultado do fluxo)</span></label>
    <div className="hint">Os dados recebidos viram variáveis: campos do JSON (<code>{{cliente}}</code>), <code>{{body}}</code> e <code>{{query}}</code>.
      No Python/JavaScript: <code>ctx["body"]</code>, <code>ctx["cliente"]</code>.</div>
    <label>Exemplo de chamada
      <pre className="out curl">${curl}</pre></label>
    <div className="row">
      <button type="button" className="btn" onClick=${() => copy(curl, 'curl')}><${Terminal} size=${14} /> ${copied === 'curl' ? 'Copiado!' : 'Copiar cURL'}</button>
      <button type="button" className="btn primary" onClick=${onTest} disabled=${testing}>${testing ? 'Enviando…' : html`<${Play} size=${14} /> Testar webhook`}</button>
    </div>
    <div className="sched-note warn"><${RadioTower} size=${14} /><span>Esta URL usa o endereço deste computador (<code>${location.host}</code>).
      Para receber chamadas de outros computadores ou da internet, o app precisa estar acessível na rede
      (host <code>0.0.0.0</code> no <code>app.py</code>) ou publicado por um túnel (ex.: ngrok, Cloudflare Tunnel).</span></div>
    ${result && html`<div className="section-title">Última chamada recebida</div><${HttpResult} result=${result} />`}
  <//>`;
}

// ============================================================================
// Repositório de arquivos: pasta onde ficam os arquivos exportados pelo nó anterior
// ============================================================================
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const fmtDate = (ts) => new Date(ts * 1000).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

const PATH_HINT = {
  local: { ph: 'C:\\Exportacoes\\Equipe   ou   \\\\servidor\\relatorios',
    hint: 'Pasta no computador onde o python app.py roda, ou pasta de rede (\\\\servidor\\compartilhamento\\pasta).' },
  azure: { ph: 'https://<conta>.blob.core.windows.net/<container>/<pasta>',
    hint: 'URL do container no Azure Portal (Contas de armazenamento → Containers → Propriedades), mais a pasta.' },
  s3: { ph: 's3://<bucket>/<pasta>',
    hint: 'Bucket e pasta. Google Cloud Storage: gs://<bucket>/<pasta> com chave HMAC (Configurações → Interoperabilidade).' },
};

function RepositorySection({ node, set, result, upstream, readOnly, allNodes }) {
  const d = node.data;
  const storage = d.kind === 'storage';
  const backend = storageBackend(d);
  const cloud = backend !== 'local';
  const source = d.mode === 'list' ? 'none' : (d.source || 'auto');
  const [list, setList] = useState(null);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const load = () => fetch(`/api/repo/${encodeURIComponent(node.id)}/files`).then((r) => r.json())
    .then((x) => { if (x.error) { setErr(x.error); setList(null); } else { setErr(''); setList(x); } })
    .catch((e) => setErr(String(e)));
  // recarrega quando muda a configuração (o servidor recebe a alteração em ~0,1 s) ou quando o nó executa
  useEffect(() => { setErr(''); const t = setTimeout(load, 600); return () => clearTimeout(t); },
    [node.id, d.folder, d.tech, d.pattern, d.sas, d.accessKey, d.secretKey, d.endpoint, d.region, result?.checked_at]);
  const remove = async (f) => {
    if (!confirm(`Apagar "${f.name}" do ${cloud ? 'armazenamento na nuvem' : 'caminho'}?`)) return;
    try { setList(await apiSend('DELETE', `/api/repo/${encodeURIComponent(node.id)}/files?name=${encodeURIComponent(f.name)}`)); }
    catch (e) { alert(e.message); }
  };
  const openFolder = () => apiSend('POST', `/api/repo/${encodeURIComponent(node.id)}/open`).catch((e) => alert(e.message));
  // nós que podem informar arquivos (o que vem antes na seta)
  const producers = upstream.filter((n) => n.type === 'device' && !TRIGGER_KINDS.includes(n.data.kind) && n.data.kind !== 'webhook'
    && (isCode(n.data) || isPostgres(n.data) || HTTP_KINDS.includes(n.data.kind) || isStore(n.data)));
  const chosen = source !== 'auto' && source !== 'none' ? (allNodes || []).find((n) => n.id === source) : null;
  const sourceOptions = [
    ['auto', producers.length ? `Nó anterior (automático: ${nodeName(producers[0])})` : 'Nó anterior (automático)'],
    ...producers.map((n) => [n.id, `${nodeName(n)}${isPython(n.data) ? ' · Python' : isJavaScript(n.data) ? ' · JavaScript' : isPostgres(n.data) ? ' · PostgreSQL' : ''}`]),
    ...(source !== 'auto' && source !== 'none' && !producers.some((n) => n.id === source)
      ? [[source, chosen ? `${nodeName(chosen)} (não está ligado antes deste nó)` : 'Nó removido — escolha outro']] : []),
    ['none', 'Nenhum — só mostrar o que já está no caminho'],
  ];
  const files = (list?.files || []).filter((f) => !q || f.name.toLowerCase().includes(q.toLowerCase()));
  const dl = (f) => `/api/repo/${encodeURIComponent(node.id)}/download?name=${encodeURIComponent(f.name)}`;
  const noPath = storage && !(d.folder || '').trim();
  const pathInfo = PATH_HINT[backend];
  const techValue = d.tech === 'Blob Storage' ? 'Azure Blob Storage' : d.tech === 'S3' ? 'AWS S3' : (d.tech || (cloud ? '' : 'Pasta local'));

  return html`<${React.Fragment}>
    <div className="section-title">${storage ? 'Armazenamento' : 'Repositório'}</div>
    <label>Tipo<${Select} value=${techValue} onChange=${set('tech')}
      options=${STORAGE_TECHS.map(([v, label]) => [v, label])} /></label>
    <label><span>Caminho${storage ? html`<span className="req"> *</span>` : ''}</span>
      <input value=${d.folder || ''} onChange=${(e) => set('folder')(e.target.value)}
        className=${noPath ? 'warn' : ''}
        placeholder=${storage || cloud ? pathInfo.ph : 'vazio = repositorio\\' + ((d.label || 'repositorio').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w.-]+/g, '-').toLowerCase()) + ' (dentro da pasta do app)'} /></label>
    <div className="hint">${pathInfo.hint} Aceita variáveis, ex.: <code>${'{{env.PASTA_EXPORT}}'}</code>.</div>

    ${backend === 'azure' && html`<label>Token SAS do container
      <input type="password" autoComplete="off" value=${d.sas || ''} onChange=${(e) => set('sas')(e.target.value)} placeholder="sv=2022-11-02&ss=b&sp=racwdl&sig=…   ou {{env.AZURE_SAS}}" /></label>
      <div className="hint">Gere em Container → <b>Tokens de acesso compartilhado</b> com Ler, Adicionar, Criar, Gravar, Excluir e Listar.</div>`}
    ${backend === 's3' && html`<${React.Fragment}>
      <div className="row">
        <label>Access Key ID<input autoComplete="off" value=${d.accessKey || ''} onChange=${(e) => set('accessKey')(e.target.value)} placeholder="{{env.AWS_ACCESS_KEY_ID}}" /></label>
        <label>Secret Access Key<input type="password" autoComplete="off" value=${d.secretKey || ''} onChange=${(e) => set('secretKey')(e.target.value)} placeholder="{{env.AWS_SECRET_ACCESS_KEY}}" /></label>
      </div>
      <div className="row">
        <label>Região<input value=${d.region || ''} onChange=${(e) => set('region')(e.target.value)} placeholder="sa-east-1" /></label>
        <label>Endpoint<input value=${d.endpoint || ''} onChange=${(e) => set('endpoint')(e.target.value)}
          placeholder=${d.tech === 'AWS S3' ? 'vazio (AWS)' : 'https://storage.googleapis.com'} /></label>
      </div>
      <div className="hint">Chaves vazias = credenciais do ambiente (<code>AWS_ACCESS_KEY_ID</code>, <code>~/.aws</code>). Endpoint só para S3 compatível (MinIO, R2, GCS). Precisa do <code>pip install boto3</code>.</div>
    <//>`}

    <label>Arquivos de<${Select} value=${source} onChange=${(v) => onSource(v)} options=${sourceOptions} /></label>
    <div className="hint">${source === 'none'
      ? 'Não recebe arquivos: só lista o que já existe no caminho (para baixar ou para os próximos nós usarem {{arquivo}}).'
      : html`<span>Pega o arquivo que ${source === 'auto' ? 'o nó anterior' : html`<b>${chosen ? nodeName(chosen) : 'o nó escolhido'}</b>`} informou. No Python: <code>output = {"arquivo": arquivo}</code> (ou <code>"arquivos": [...]</code>).</span>`}</div>
    ${source !== 'none' && html`<div className="row">
      <label>Ao executar<${Select} value=${d.mode === 'move' ? 'move' : 'copy'} onChange=${set('mode')} options=${[
        ['copy', cloud ? 'Enviar uma cópia' : 'Copiar o arquivo'], ['move', cloud ? 'Enviar e apagar o local' : 'Mover o arquivo']]} /></label>
      <label>Se já existir<${Select} value=${d.conflict || 'version'} onChange=${set('conflict')} options=${[
        ['version', 'Manter os dois (adiciona data/hora)'], ['replace', 'Substituir']]} /></label>
    </div>`}

    <div className="repo-head">
      <b>Arquivos</b>
      ${list && !noPath && !err && html`<span className="muted">${list.total} · ${fmtSize(list.size || 0)}</span>`}
      <span className="grow"></span>
      ${!readOnly && !cloud && !noPath && html`<button type="button" className="icon-btn" title="Abrir a pasta no Explorer (no computador do servidor)" onClick=${openFolder}><${FolderOpen} size=${14} /></button>`}
      <button type="button" className="icon-btn" title="Atualizar" onClick=${load}><${RefreshCw} size=${14} /></button>
    </div>
    ${noPath && html`<div className="hint">Informe o caminho acima para ver e guardar arquivos.</div>`}
    ${list?.folder && !noPath && !err && html`<div className="repo-path" title=${list.folder}>${list.folder}</div>`}
    ${err && html`<div className="hint error">${err}</div>`}
    ${list && !noPath && !list.exists && html`<div className="hint">A pasta ainda não existe — ela é criada na primeira execução.</div>`}
    ${list?.total > 8 && html`<input className="repo-search" placeholder="Buscar arquivo" value=${q} onChange=${(e) => setQ(e.target.value)} />`}
    ${list?.exists && !noPath && !err && html`<div className="repo-files">
      ${files.length === 0 && html`<div className="hint">${q ? 'Nenhum arquivo com esse nome.' : 'Nenhum arquivo ainda.'}</div>`}
      ${files.slice(0, 100).map((f) => html`<div key=${f.name} className=${'repo-file' + ((result?.saved || []).includes(f.name) ? ' fresh' : '')}>
        <a href=${dl(f)} download title=${`Baixar ${f.name}`}><${Download} size=${14} /><span className="repo-name">${f.name}</span></a>
        <span className="repo-meta">${fmtSize(f.size)} · ${fmtDate(f.modified)}</span>
        ${!readOnly && html`<button type="button" className="icon-btn" title="Apagar arquivo" onClick=${() => remove(f)}><${Trash2} size=${13} /></button>`}
      </div>`)}
      ${list.total > list.files.length && html`<div className="hint">Mostrando os ${list.files.length} mais recentes de ${list.total}.</div>`}
    </div>`}

    <div className="section-title">Opções</div>
    <div className="row">
      <label>Filtro<input value=${d.pattern || ''} onChange=${(e) => set('pattern')(e.target.value)} placeholder="*.txt; *.csv" /></label>
      <label>Manter os últimos<input type="number" min="0" value=${d.keep ?? ''} onChange=${(e) => set('keep')(e.target.value)} placeholder="0 = todos" /></label>
    </div>
    <label className="switch"><input type="checkbox" checked=${!!d.byDate} onChange=${(e) => set('byDate')(e.target.checked)} />
      <span>Organizar em subpastas por data (AAAA-MM-DD)</span></label>
    ${Number(d.keep) > 0 && html`<div className="hint">Depois de cada execução apaga os mais antigos e mantém só ${d.keep} arquivo(s)${d.pattern ? ` com o filtro ${d.pattern}` : ''}.</div>`}
  <//>`;

  function onSource(v) {
    // "Só listar" antigo ficava em mode; agora a escolha fica em source
    const patch = { source: v };
    if (d.mode === 'list') patch.mode = 'copy';
    set('source')(v);
    if (patch.mode) set('mode')(patch.mode);
  }
}

function NodePanel({ node, nodes, edges, nodeResult, trigger, onTrigTick, onChange, onResizable, onDelete, onDuplicate, onClose }) {
  const { readOnly } = useContext(StatusCtx);
  const def = KINDS[node.data.kind];
  const d = node.data;
  const set = (key) => (val) => onChange({ [key]: val });
  const [running, setRunning] = useState(false);
  const [localResult, setLocalResult] = useState(null);
  const [liveVars, setLiveVars] = useState(null);
  const result = localResult && (!nodeResult || localResult.checked_at >= nodeResult.checked_at) ? localResult : nodeResult;
  const upstream = useMemo(() => upstreamNodes(node.id, nodes, edges), [node.id, nodes, edges]);
  const js = isJavaScript(d), python = isPython(d) || js, postgres = isPostgres(d), http = HTTP_KINDS.includes(d.kind), repo = isRepository(d), store = isStore(d);
  const isHook = d.kind === 'webhook', isSched = d.kind === 'schedule';
  const runTrigger = async () => {
    setRunning(true);
    try { await apiSend('POST', `/api/triggers/${node.id}/run`); } catch (err) { alert(err.message); }
    setTimeout(() => { setRunning(false); onTrigTick?.(); }, 800);
  };
  const testHook = async () => {
    setRunning(true);
    try {
      await _fetch(`/hook/${d.hookToken}`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teste: true, origem: 'Live Diagram', enviadoEm: new Date().toISOString() }) });
    } catch (err) { alert(err.message); }
    setRunning(false);
  };
  // variáveis disponíveis (o nó mais próximo vence quando o nome se repete)
  const available = [];
  for (const n of upstream) for (const v of producedVars(n)) {
    if (!v.startsWith('(') && !available.some(([x]) => x === v)) available.push([v, nodeName(n)]);
  }

  const runNode = async () => {
    setRunning(true);
    try { setLocalResult(await postJson('/api/node/run', { node, nodes, edges })); }
    catch (err) { setLocalResult({ status: 'error', label: 'ERRO', detail: err?.message || String(err), checked_at: Date.now() / 1000 }); }
    setRunning(false);
  };
  const sendRequest = async () => {
    setRunning(true);
    try { setLocalResult(await postJson('/api/node/request', { node, nodes, edges })); }
    catch (err) { setLocalResult({ status: 'error', label: 'ERRO', detail: err?.message || String(err), checked_at: Date.now() / 1000 }); }
    setRunning(false);
    loadVars();
  };
  const loadVars = () => fetch('/api/vars').then((r) => r.json()).then((v) => setLiveVars(v[node.id] || { vars: {} }));
  const clearVars = () => fetch(`/api/vars/${node.id}`, { method: 'DELETE' }).then(loadVars);
  useEffect(() => { if (http) loadVars(); }, [node.id]);

  const rules = d.extract || [];
  const setRule = (i, patch) => set('extract')(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return html`
    <div className=${'panel' + (python || postgres ? ' wide' : '')}>
      <header>
        <div className="panel-icon" style=${{ background: colorFor(d.kind, d) }}><${KindIcon} kind=${d.kind} data=${d} size=${18} /></div>
        <div><div className="panel-kind">${def.name}</div><div className="panel-title">${d.label || def.name}</div></div>
        <button className="icon-btn" onClick=${onClose} title="Fechar"><${X} size=${16} /></button>
      </header>
      <div className="panel-body"><fieldset className="ro-fieldset" disabled=${readOnly}>
        <label className="switch" title="Mostra alças nas bordas do quadrado para aumentar/diminuir">
          <input type="checkbox" checked=${!!d.resizable} onChange=${(e) => onResizable(e.target.checked)} />
          <span>Editar tamanho do quadrado</span>
        </label>
        ${d.resizable && html`<div className="hint">Arraste as bordas ou os cantos do quadrado selecionado. Desmarque para voltar ao tamanho padrão.</div>`}
        <label>Nome<${Field} field=${{ key: 'label' }} value=${d.label} onChange=${set('label')} /></label>
        ${def.fields.map((f) => html`<label key=${f.key}>${f.label}<${Field} field=${f} value=${d[f.key]} onChange=${set(f.key)} /></label>`)}
        <label>Descrição<${Field} field=${{ type: 'textarea', placeholder: 'O que este componente faz…' }} value=${d.description} onChange=${set('description')} /></label>

        ${isSched && html`<${ScheduleSection} node=${node} set=${set} trigger=${trigger} onRunNow=${runTrigger} running=${running || trigger?.running} />`}
        ${isHook && html`<${WebhookSection} node=${node} set=${set} result=${nodeResult} onTest=${testHook} testing=${running} />`}

        ${store && html`<${RepositorySection} node=${node} set=${set} result=${result} upstream=${upstream} readOnly=${readOnly} allNodes=${nodes} />`}

        ${(http || python || postgres || repo) && html`<div className="flow-toggle">
          <label>No "Executar fluxo"
            <${Select} value=${d.runInFlow === true ? 'yes' : d.runInFlow === false ? 'no' : 'auto'}
              onChange=${(v) => set('runInFlow')(v === 'yes' ? true : v === 'no' ? false : undefined)}
              options=${[['auto', 'Automático'], ['yes', 'Sempre executar'], ['no', 'Não executar']]} /></label>
          <div className="hint">${nodeAction(node)
            ? html`<b>Executa</b> ${python ? 'o código' : postgres ? 'a query' : repo ? 'o repositório (guarda os arquivos do nó anterior)' : 'a requisição configurada abaixo'} quando você clicar em ▶ Executar fluxo.`
            : html`<b>Não executa</b> no fluxo${http ? ' (configure método/body/token e a URL abaixo, ou escolha "Sempre executar")' : python ? ' (escreva o código)' : postgres ? ' (escreva a query)' : ''}.`}</div>
        </div>`}

        ${http && html`<${React.Fragment}>
          <div className="section-title">Requisição (conexão)</div>
          <div className="hint">Método, token, headers e body usados pelas conexões que testam este nó via HTTP. Cada conexão pode sobrescrever.</div>
          <${RequestEditor} value=${d.request} onChange=${set('request')} methodOptions=${HTTP_METHODS} upstream=${upstream}
            urlHint=${nodeUrlHint(d)} />
          <button className="btn primary" onClick=${sendRequest} disabled=${running}
            title="Envia a requisição real configurada acima e mostra a resposta">
            ${running ? html`<span className="spinner"></span> Enviando…` : html`<${Play} size=${14} /> Enviar requisição e ver resposta`}</button>
          ${result && html`<${HttpResult} result=${result} />`}

          <div className="section-title">Saída · variáveis da resposta</div>
          <div className="hint">Use quando esta API devolve um token (login). Os próximos nós usam <code>{{token}}</code> ou "Usar token de um nó anterior".</div>
          <label className="switch">
            <input type="checkbox" checked=${d.autoToken !== false} onChange=${(e) => set('autoToken')(e.target.checked)} />
            <span>Detectar token automaticamente (access_token, token, jwt…)</span>
          </label>
          ${rules.map((r, i) => html`<div key=${i} className="kv">
            <input placeholder="nome (ex.: token)" value=${r.name || ''} onChange=${(e) => setRule(i, { name: e.target.value })} />
            <input placeholder="caminho (ex.: data.accessToken)" value=${r.path || ''} onChange=${(e) => setRule(i, { path: e.target.value })} />
            <button type="button" className="icon-btn" title="Remover" onClick=${() => set('extract')(rules.filter((_, j) => j !== i))}><${X} size=${14} /></button>
          </div>`)}
          <button type="button" className="btn" onClick=${() => set('extract')([...rules, { name: rules.length ? '' : 'token', path: '' }])}><${Plus} size=${14} /> Extrair campo da resposta</button>
          <div className="hint">Caminho JSON: <code>access_token</code>, <code>data.token</code>, <code>result[0].id</code> · header: <code>header:Authorization</code></div>
          <label>Reutilizar o token por (s)<${Field} field=${{ type: 'number', placeholder: '300' }} value=${d.varsTtl} onChange=${set('varsTtl')} /></label>
          ${liveVars && html`<div className="vars-box">
            <div className="vars-head"><${KeyRound} size=${13} /> Token / variáveis atuais
              <button type="button" className="icon-btn" title="Atualizar" onClick=${loadVars}><${RefreshCw} size=${13} /></button>
              ${Object.keys(liveVars.vars || {}).length > 0 && html`<button type="button" className="link-btn" onClick=${clearVars}>limpar</button>`}
            </div>
            ${Object.keys(liveVars.vars || {}).length
              ? html`<div className="vars">${Object.entries(liveVars.vars).map(([k, v]) => html`<div key=${k}><code>{{${k}}}</code><span>${v}</span></div>`)}</div>`
              : html`<div className="hint">Nenhum ainda. Clique em <b>Enviar requisição e ver resposta</b> acima.</div>`}
          </div>`}
        <//>`}

        ${python && html`<${React.Fragment}>
          <div className="section-title">Código ${js ? 'JavaScript (Node.js)' : 'Python'}</div>
          <${CodeEditor} value=${d.code} onChange=${set('code')} placeholder=${js ? JS_PLACEHOLDER : PY_PLACEHOLDER} onRun=${runNode} rows=${14} />
          <div className="hint">
            <code>ctx</code> traz as variáveis dos nós anteriores${available.length ? html` (${available.map(([v, n], i) => html`<span key=${i}>${i ? ', ' : ''}<code>${js ? `ctx.${v}` : `ctx["${v}"]`}</code> de ${n}</span>`)})` : ''}. <code>ctx${js ? '.rows' : '["rows"]'}</code> traz as linhas de uma query anterior.
            ${js
              ? html`Defina <code>output = {...}</code> para passar valores adiante. Pode usar <code>await</code> (ex.: <code>await fetch(url)</code>) e <code>require</code>. Precisa do Node.js instalado.`
              : html`Defina <code>output = {...}</code> para passar valores adiante. Usa o Python e os pacotes do ambiente onde o app roda.`}
          </div>
          <label>Tempo máximo (s)<${Field} field=${{ type: 'number', placeholder: '30' }} value=${d.codeTimeout} onChange=${set('codeTimeout')} /></label>
        <//>`}

        ${postgres && html`<${React.Fragment}>
          <div className="section-title">Query SQL</div>
          <${CodeEditor} value=${d.query} onChange=${set('query')} placeholder=${SQL_PLACEHOLDER} onRun=${runNode} rows=${8} />
          <label className="switch" title="Executa dentro de uma transação READ ONLY: INSERT/UPDATE/DELETE são bloqueados">
            <input type="checkbox" checked=${d.readonly !== false} onChange=${(e) => set('readonly')(e.target.checked)} />
            <span>Somente leitura (bloqueia INSERT/UPDATE/DELETE)</span>
          </label>
          ${d.readonly === false && html`<div className="hint error">Atenção: a query pode alterar dados e é gravada (commit) na hora.</div>`}
          <div className="hint">Aceita <code>{{variável}}</code> dos nós anteriores${available.length ? html` (${available.map(([v], i) => html`<span key=${i}>${i ? ', ' : ''}<code>{{${v}}}</code></span>`)})` : ''}. A 1ª linha do resultado vira variável para os próximos nós.</div>
          <label>Tempo máximo (s)<${Field} field=${{ type: 'number', placeholder: '30' }} value=${d.queryTimeout} onChange=${set('queryTimeout')} /></label>
        <//>`}

        ${(python || postgres || repo) && html`<${React.Fragment}>
          <button className="btn primary" onClick=${runNode} disabled=${running} title=${repo ? 'Pega o arquivo informado pelo nó anterior e guarda na pasta' : 'Ctrl+Enter no editor também executa'}>
            ${running ? html`<span className="spinner"></span> Executando…` : html`<${Play} size=${14} /> ${python ? 'Executar código' : repo ? 'Executar agora (guardar arquivo)' : 'Executar query'}`}</button>
          ${result && html`<div className="result" style=${{ borderColor: STATUS_COLORS[result.status] }}>
            <div className="result-head" style=${{ color: STATUS_COLORS[result.status] }}>
              <span className="dot" style=${{ background: STATUS_COLORS[result.status] }}></span>
              ${STATUS_TEXT[result.status] || result.status} — ${result.label}
            </div>
            <div className="result-detail">${result.detail}</div>
            <${RunOutput} result=${result} />
            ${result.checked_at && html`<div className="result-time">Executado: ${new Date(result.checked_at * 1000).toLocaleTimeString('pt-BR')}</div>`}
          </div>`}
        <//>`}
      </fieldset></div>
      ${!readOnly && html`<footer>
        <button className="btn" onClick=${onDuplicate}><${Copy} size=${14} /> Duplicar</button>
        <button className="btn danger" onClick=${onDelete}><${Trash2} size=${14} /> Excluir</button>
      </footer>`}
    </div>`;
}

// Largura / altura de um elemento (imagem mantém a proporção)
function SizeControl({ node, onSize, keepRatio, src }) {
  const w = Math.round(node.width ?? node.measured?.width ?? 160);
  const h = Math.round(node.height ?? node.measured?.height ?? 100);
  const ratio = h ? w / h : 1;
  const [natural, setNatural] = useState(null);
  useEffect(() => {
    if (!src) return;
    const img = new Image();
    img.onload = () => setNatural({ w: img.naturalWidth, h: img.naturalHeight });
    img.src = src;
  }, [src]);
  const setW = (nw) => { nw = Math.max(20, Math.min(2000, Number(nw) || 20)); onSize(nw, keepRatio ? Math.round(nw / ratio) : h); };
  const setH = (nh) => { nh = Math.max(20, Math.min(2000, Number(nh) || 20)); onSize(keepRatio ? Math.round(nh * ratio) : w, nh); };
  const fitNatural = () => {
    if (!natural) return;
    const s = Math.min(1, 480 / Math.max(natural.w, natural.h));
    onSize(Math.round(natural.w * s), Math.round(natural.h * s));
  };
  return html`<div className="size-ctl">
    <div className="size-head"><${Scaling} size=${14} /> Tamanho <span className="muted">${keepRatio ? '(mantém a proporção)' : ''}</span></div>
    <input type="range" min="20" max="800" step="2" value=${Math.min(w, 800)} onInput=${(e) => setW(e.target.value)} />
    <div className="row">
      <label>Largura<input type="number" value=${w} onChange=${(e) => setW(e.target.value)} /></label>
      <label>Altura<input type="number" value=${h} onChange=${(e) => setH(e.target.value)} /></label>
    </div>
    <div className="size-presets">
      ${[['P', 60], ['M', 120], ['G', 220]].map(([l, v]) => html`<button key=${l} type="button" className="btn" onClick=${() => setW(v)}>${l}</button>`)}
      ${keepRatio && natural && html`<button type="button" className="btn" onClick=${fitNatural} title="Proporção original da imagem">Original</button>`}
    </div>
    <div className="hint">Também dá para arrastar as alças (quadradinhos) nas bordas do elemento selecionado.</div>
  </div>`;
}

function ConditionPanel({ node, nodes, getLastResult, onChange, onSize, onDelete, onDuplicate, onClose }) {
  const { readOnly } = useContext(StatusCtx);
  const d = node.data;
  const set = (k) => (v) => onChange({ [k]: v });
  const rules = d.rules || [];
  const setRule = (i, patch) => set('rules')(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const devices = nodes.filter((n) => n.type === 'device');
  const fileRef = useRef(null);
  const [uploading, setUploading] = useState(false);
  const upload = async (file) => {
    if (!file) return;
    setUploading(true);
    const res = await fetch('/api/upload', { method: 'POST', headers: { 'Content-Type': file.type }, body: file })
      .then((r) => r.json()).catch((err) => ({ error: String(err) }));
    setUploading(false);
    if (res.url) onChange({ src: res.url, content: 'image' }); else alert(res.error || 'Falha ao enviar a imagem');
  };
  const sim = evalCondition(d, getLastResult);
  const simShow = condVisible(d, getLastResult);
  const whenFalse = d.showWhen === 'false';

  return html`
    <div className="panel">
      <header>
        <div className="panel-icon" style=${{ background: '#7c3aed' }}><${GitBranch} size=${18} color="white" /></div>
        <div><div className="panel-kind">Condição (SE)</div><div className="panel-title">${d.label || 'Condição'}</div></div>
        <button className="icon-btn" onClick=${onClose} title="Fechar"><${X} size=${16} /></button>
      </header>
      <div className="panel-body"><fieldset className="ro-fieldset" disabled=${readOnly}>
        <div className="cond-explain"><${Zap} size=${15} />
          <div>Este elemento fica <b>oculto</b>. Ele só aparece ao clicar em <b>▶ Executar fluxo</b>, e somente se a regra abaixo for verdadeira.
          Fora da execução ele aparece tracejado, só para você posicionar e editar.</div></div>
        <label>Nome<input value=${d.label || ''} onChange=${(e) => set('label')(e.target.value)} placeholder="ex.: WhatsApp enviado" /></label>

        <div className="section-title">Regra (SE)</div>
        ${rules.map((r, i) => html`<${React.Fragment} key=${i}>
          ${i > 0 && html`<div className="cond-join">
            <${Segmented} value=${d.join || 'and'} onChange=${set('join')}
              options=${[['and', 'Todas as regras precisam ser verdadeiras', html`<span className="seg-text">E</span>`], ['or', 'Basta uma regra ser verdadeira', html`<span className="seg-text">OU</span>`]]} />
          </div>`}
          <div className="cond-rule">
            <div className="row">
              <label>Nó<${Select} value=${r.node || ''} onChange=${(v) => setRule(i, { node: v })}
                options=${[['', '— escolha o nó —'], ...devices.map((n) => [n.id, nodeName(n)])]} /></label>
              <button type="button" className="icon-btn" title="Remover regra" onClick=${() => set('rules')(rules.filter((_, j) => j !== i))}><${X} size=${14} /></button>
            </div>
            <div className="row">
              <label>Campo<${Select} value=${r.field || 'code'} options=${COND_FIELDS} onChange=${(v) => setRule(i, { field: v })} /></label>
              <label>Operador<${Select} value=${r.op || 'eq'} options=${COND_OPS} onChange=${(v) => setRule(i, { op: v })} /></label>
            </div>
            <label>Valor<input value=${r.value ?? ''} onChange=${(e) => setRule(i, { value: e.target.value })}
              placeholder=${(r.field || 'code') === 'code' ? '200   ou   200,201   ou   2xx' : (r.field === 'status' ? 'ok · atenção · falha' : 'texto (like aceita % e _)')} /></label>
          </div>
        <//>`)}
        <button type="button" className="btn" onClick=${() => set('rules')([...rules, { node: rules[0]?.node || '', field: 'code', op: 'eq', value: '' }])}>
          <${Plus} size=${14} /> Adicionar regra (E / OU)</button>
        <div className="hint">
          <b>igual / diferente</b> aceitam lista (<code>200,201</code>) e faixa (<code>2xx</code>, <code>4xx</code>).
          <b>like</b> ignora maiúsculas e acentos: <code>sucesso</code> encontra "Sucesso" e "SUCESSO"; use <code>%</code> como curinga (<code>%enviad%</code>).
        </div>
        <div className="section-title">Mostrar quando a regra for</div>
        <div className="when-pick">
          <button type="button" className=${'when-btn' + (!whenFalse ? ' active yes' : '')} onClick=${() => set('showWhen')('true')}>✓ VERDADEIRA</button>
          <button type="button" className=${'when-btn' + (whenFalse ? ' active no' : '')} onClick=${() => set('showWhen')('false')}>✗ FALSA</button>
        </div>
        <div className="hint">${whenFalse
          ? html`Aparece quando a regra <b>não</b> for atendida. Ex.: regra <code>código igual 200</code> + FALSA = aparece quando o envio <b>falhar</b>.`
          : html`Aparece quando a regra for atendida. Ex.: regra <code>código igual 200</code> + VERDADEIRA = aparece quando o envio <b>der certo</b>.`}</div>
        <div className=${'cond-sim ' + (simShow === true ? 'yes' : simShow === false ? 'no' : '')}>
          Com o último resultado: ${sim.ok === null ? 'ainda sem resultado (teste ou execute o nó)'
            : html`regra ${sim.ok ? 'VERDADEIRA' : 'FALSA'} → ${simShow ? 'APARECERIA ✓' : 'NÃO apareceria ✗'}`}
          ${sim.parts.filter((x) => x.ok !== null).map((x, i) => html`<div key=${i} className="muted">${ruleText(x.rule, nodes)} → valor atual: ${String(x.actual).slice(0, 40) || '(vazio)'}</div>`)}
        </div>

        <div className="section-title">O que mostrar</div>
        <${Segmented} value=${d.content || 'text'} onChange=${set('content')}
          options=${[['text', 'Texto', html`<span className="seg-text">Texto</span>`], ['image', 'Imagem (PNG, JPG…)', html`<span className="seg-text">Imagem</span>`]]} />
        ${(d.content || 'text') === 'image' ? html`<${React.Fragment}>
          <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" ref=${fileRef} style=${{ display: 'none' }}
            onChange=${(e) => { upload(e.target.files[0]); e.target.value = ''; }} />
          ${d.src && html`<img className="cond-preview" src=${d.src} alt="" />`}
          <${SizeControl} node=${node} onSize=${onSize} keepRatio=${true} src=${d.src} />
          <button type="button" className="btn" onClick=${() => fileRef.current.click()} disabled=${uploading}>
            <${ImagePlus} size=${14} /> ${uploading ? 'Enviando…' : d.src ? 'Trocar imagem' : 'Escolher imagem'}</button>
          <div className="hint">Dica: arraste o elemento para cima do nó (ex.: em cima da API de envio) e ajuste o tamanho pelas bordas.</div>
        <//>` : html`<${React.Fragment}>
          <label>Texto<textarea rows="3" value=${d.text || ''} onChange=${(e) => set('text')(e.target.value)} placeholder="✅ Mensagem enviada!" /></label>
          <${SizeControl} node=${node} onSize=${onSize} keepRatio=${false} />
          <div className="row">
            <label>Fonte<input type="number" value=${d.fontSize || 18} onChange=${(e) => set('fontSize')(e.target.value)} /></label>
            <label>Cor<input type="color" value=${d.textColor || '#0f172a'} onInput=${(e) => set('textColor')(e.target.value)} /></label>
            <label>Fundo<input type="color" value=${d.bg || '#ffffff'} onInput=${(e) => set('bg')(e.target.value)} /></label>
          </div>
        <//>`}
      </fieldset></div>
      ${!readOnly && html`<footer>
        <button className="btn" onClick=${onDuplicate}><${Copy} size=${14} /> Duplicar</button>
        <button className="btn danger" onClick=${onDelete}><${Trash2} size=${14} /> Excluir</button>
      </footer>`}
    </div>`;
}

const CHECK_TYPES = [
  ['none', 'Sem teste'],
  ['ping', 'Ping (ICMP)'],
  ['tcp', 'Porta TCP'],
  ['http', 'HTTP – chamada real da API'],
  ['curl', 'cURL – checagem leve (health check)'],
  ['run', 'Executar código / query do destino'],
];

// Mostra/copia o comando cURL equivalente à conexão
function CurlBox({ edge, nodes, edges }) {
  const [cmd, setCmd] = useState(null);
  const [copied, setCopied] = useState(false);
  const load = async (resolve) => {
    const r = await postJson('/api/curl', { edge, nodes, edges, resolve });
    setCmd(r.command ? { text: r.command, resolved: resolve, missing: r.missing || [] } : { text: '', error: r.error });
  };
  const copy = () => { navigator.clipboard?.writeText(cmd.text); setCopied(true); setTimeout(() => setCopied(false), 1500); };
  return html`<div className="curl-box">
    <div className="row">
      <button type="button" className="btn" onClick=${() => load(false)}><${Terminal} size=${14} /> Ver comando cURL</button>
      <button type="button" className="btn" onClick=${() => load(true)} title="Troca {{token}} pelo valor real (pode fazer login na API de autenticação)"><${KeyRound} size=${14} /> Com token real</button>
    </div>
    ${cmd && (cmd.error ? html`<div className="hint error">${cmd.error}</div>` : html`<${React.Fragment}>
      <pre className="out curl">${cmd.text}</pre>
      <div className="row curl-actions">
        <button type="button" className="btn" onClick=${copy}><${Copy} size=${14} /> ${copied ? 'Copiado!' : 'Copiar'}</button>
        <button type="button" className="link-btn" onClick=${() => setCmd(null)}>fechar</button>
      </div>
      ${cmd.resolved && html`<div className="hint error">Contém o token real — não compartilhe.</div>`}
      ${cmd.missing?.length > 0 && html`<div className="hint error">Não resolvido: ${cmd.missing.join(', ')}</div>`}
    <//>`)}
  </div>`;
}

function EdgePanel({ edge, nodes, edges, result, onChange, onTest, onDelete, onClose }) {
  const { readOnly } = useContext(StatusCtx);
  const source = nodes.find((n) => n.id === edge.source);
  const target = nodes.find((n) => n.id === edge.target);
  const testSource = edge.data?.check?.testNode === 'source';
  const tested = testSource ? source : target;          // nó cujo IP/URL é testado
  const td = tested?.data || {};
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
  const upstream = useMemo(() => upstreamNodes(edge.source, nodes, edges, true), [edge.source, nodes, edges]);
  const runnable = isRunnable(td);
  const typeOpts = CHECK_TYPES.filter(([k]) => k !== 'run' || runnable || type === 'run');
  const [testing, setTesting] = useState(false);
  const test = async () => { setTesting(true); try { await onTest(); } finally { setTesting(false); } };

  return html`
    <div className="panel">
      <header>
        <div className="panel-icon" style=${{ background: STATUS_COLORS[status] }}><${Activity} size=${18} color="white" /></div>
        <div><div className="panel-kind">Conexão</div>
          <div className="panel-title">${nodeName(source)} → ${nodeName(target)}</div></div>
        <button className="icon-btn" onClick=${onClose}><${X} size=${16} /></button>
      </header>
      <div className="panel-body"><fieldset className="ro-fieldset" disabled=${readOnly}>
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
          <${Select} value=${type} options=${typeOpts} onChange=${setCheck('type')} /></label>
        ${type === 'http' && check.enabled && Number(check.interval || 10) < 30 && html`<div className="hint">
          O teste contínuo HTTP chama a API de verdade a cada ${check.interval || 10}s. Para só saber se ela está no ar, use <b>cURL – checagem leve</b>.</div>`}

        ${['ping', 'tcp', 'curl', 'http'].includes(type) && html`<div className="tested-box">
          <label>Nó testado
            <${Select} value=${testSource ? 'source' : 'target'}
              onChange=${(v) => onChange({ check: { ...check, testNode: v, url: '', host: '', port: '' } })}
              options=${[['target', `Destino: ${nodeName(target)}`], ['source', `Origem: ${nodeName(source)}`]]} /></label>
          <div className="hint">O teste testa o IP/URL de <b>${nodeName(tested)}</b> e parte <b>deste computador</b>
            (onde o <code>python app.py</code> está rodando) — não do servidor de origem.</div>
        </div>`}
        ${(type === 'ping' || type === 'tcp') && html`
          <label>IP / Host
            <${Field} field=${{ placeholder: inferredHost ? `${inferredHost} (do nó testado)` : '10.0.0.5' }} value=${check.host} onChange=${setCheck('host')} /></label>`}
        ${type === 'tcp' && html`
          <label>Porta
            <${Field} field=${{ type: 'number', placeholder: td.port ? `${td.port} (do nó testado)` : '5432' }} value=${check.port} onChange=${setCheck('port')} /></label>`}
        ${type === 'http' && html`
          <${React.Fragment}>
            <label>URL
              <${Field} field=${{ placeholder: inferredUrl ? `${inferredUrl} (do nó testado)` : 'https://api.empresa.com/health' }} value=${check.url} onChange=${setCheck('url')} /></label>
            <div className="row">
              <label>Método<${Select} value=${check.method || ''} options=${methodOpts} onChange=${setCheck('method')} /></label>
              <label>Status esperado<${Field} field=${{ placeholder: '2xx,3xx' }} value=${check.expected} onChange=${setCheck('expected')} /></label>
            </div>
            <label className="switch">
              <input type="checkbox" checked=${check.verify_ssl === false} onChange=${(e) => setCheck('verify_ssl')(!e.target.checked)} />
              <span>Ignorar certificado SSL (autoassinado)</span>
            </label>
            <div className="section-title">Requisição</div>
            <${RequestEditor} value=${check.request} onChange=${setCheck('request')} inherited=${inherited} upstream=${upstream} />
            <${CurlBox} edge=${edge} nodes=${nodes} edges=${edges} />
          <//>`}
        ${type === 'curl' && html`
          <${React.Fragment}>
            <div className="hint">Confirma que a API está no ar e aceitando conexões <b>sem fazer a chamada real</b>: sem body, sem token, sem POST. Não gasta cota nem cria registros. Ideal para o teste contínuo.</div>
            <label>URL
              <${Field} field=${{ placeholder: nodeUrlHint(td) ? `${nodeUrlHint(td)} (do nó testado)` : inferredHost ? `vazio = ping em ${inferredHost}${td.port ? ' / porta ' + td.port : ''}` : 'https://api.empresa.com' }} value=${check.url} onChange=${setCheck('url')} /></label>
            <label>Verificação
              <${Select} value=${check.lightMode || 'connect'} onChange=${setCheck('lightMode')} options=${[
                ['connect', 'Só conexão (DNS + TCP + TLS) – nenhuma requisição HTTP'],
                ['head', 'HEAD sem token – confirma que o servidor HTTP responde'],
              ]} /></label>
            <label className="switch">
              <input type="checkbox" checked=${check.verify_ssl === false} onChange=${(e) => setCheck('verify_ssl')(!e.target.checked)} />
              <span>Ignorar certificado SSL (autoassinado)</span>
            </label>
            <${CurlBox} edge=${edge} nodes=${nodes} edges=${edges} />
          <//>`}
        ${type === 'run' && html`<div className="hint">
          ${runnable ? html`Executa ${isPython(td) ? 'o código Python' : isJavaScript(td) ? 'o código JavaScript' : isRepository(td) ? (td.kind === 'storage' ? 'o armazenamento (guarda os arquivos no caminho)' : 'o repositório (guarda os arquivos do nó anterior)') : 'a query'} de <b>${nodeName(target)}</b>. Configure no próprio nó (clique nele).`
            : html`O destino não é um nó Python, PostgreSQL ou Repositório.`}
          ${check.enabled ? html` <b>Atenção:</b> com teste contínuo ele roda a cada ${check.interval || 60}s.` : ''}</div>`}
        ${type !== 'none' && html`<${React.Fragment}>
          <div className="row">
            <label>Intervalo (s)<${Field} field=${{ type: 'number', placeholder: type === 'curl' || type === 'run' ? '60' : '10' }} value=${check.interval} onChange=${setCheck('interval')} /></label>
            <label>Timeout (s)<${Field} field=${{ type: 'number', placeholder: '3' }} value=${check.timeout} onChange=${setCheck('timeout')} /></label>
          </div>
          <button className="btn primary" onClick=${test} disabled=${testing}>
            ${testing ? html`<span className="spinner"></span> Testando…` : html`<${Play} size=${14} /> ${type === 'run' ? 'Executar agora' : 'Testar agora'}`}</button>
        <//>`}

        ${result && html`
          <div className="result" style=${{ borderColor: STATUS_COLORS[result.status] }}>
            <div className="result-head" style=${{ color: STATUS_COLORS[result.status] }}>
              <span className="dot" style=${{ background: STATUS_COLORS[result.status] }}></span>
              ${STATUS_TEXT[result.status] || result.status} — ${result.label}
            </div>
            <div className="result-detail">${result.detail}</div>
            <${RunOutput} result=${result} />
            ${result.response && html`<details className="result-response" open><summary>Resposta do servidor</summary><pre>${result.response}</pre></details>`}
            <div className="result-time">Último teste: ${new Date(result.checked_at * 1000).toLocaleTimeString('pt-BR')}</div>
          </div>`}
      </fieldset></div>
      ${!readOnly && html`<footer><button className="btn danger" onClick=${onDelete}><${Trash2} size=${14} /> Excluir conexão</button></footer>`}
    </div>`;
}

// ============================================================================
// Execução manual do fluxo (botão play, estilo n8n)
// ============================================================================
const hasTest = (e) => (e.data?.check?.type || 'none') !== 'none';

// O que o próprio nó executa no "Executar fluxo":
//   'request' → API com requisição configurada (método/body/token/URL) · 'run' → Python com código / PostgreSQL com query
function nodeAction(n) {
  if (n?.type !== 'device') return null;
  const d = n.data || {};
  if (d.runInFlow === false) return null;
  if (isCode(d)) return (d.code || '').trim() ? 'run' : null;
  if (isPostgres(d)) return (d.query || '').trim() ? 'run' : null;
  if (isRepository(d)) return 'run';
  if (!HTTP_KINDS.includes(d.kind)) return null;
  const r = d.request || {};
  const hasUrl = !!(nodeUrlHint(d) || (r.url || '').includes('://'));
  if (d.runInFlow === true) return hasUrl ? 'request' : null;
  const configured = r.url || (r.method && r.method !== 'GET') || (r.bodyType && r.bodyType !== 'none')
    || (r.auth?.type && r.auth.type !== 'none') || (r.headers || []).some((h) => h.key);
  return configured && hasUrl ? 'request' : null;
}
const ACTION_NAME = { request: 'REQUISIÇÃO', run: 'EXECUTAR' };

// Plano de execução: percorre os nós no sentido das setas (da esquerda para a direita).
// Para cada nó: primeiro os testes das conexões que chegam nele, depois a ação do próprio nó
// (requisição da API, código Python, query) — a não ser que uma conexão já faça a mesma coisa.
function executionPlan(nodes, edges) {
  const dev = nodes.filter((n) => n.type === 'device');
  const ids = new Set(dev.map((n) => n.id));
  const links = edges.filter((e) => ids.has(e.source) && ids.has(e.target));
  const pos = Object.fromEntries(dev.map((n) => [n.id, n.position || { x: 0, y: 0 }]));
  const byPos = (a, b) => (pos[a]?.x ?? 0) - (pos[b]?.x ?? 0) || (pos[a]?.y ?? 0) - (pos[b]?.y ?? 0);
  const indeg = Object.fromEntries(dev.map((n) => [n.id, 0]));
  links.forEach((e) => { indeg[e.target]++; });
  const queue = dev.map((n) => n.id).filter((id) => !indeg[id]).sort(byPos);
  const order = [], seen = new Set();
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id); order.push(id);
    links.filter((e) => e.source === id).sort((a, b) => byPos(a.target, b.target))
      .forEach((e) => { if (--indeg[e.target] === 0) queue.push(e.target); });
  }
  dev.map((n) => n.id).filter((id) => !seen.has(id)).sort(byPos).forEach((id) => order.push(id)); // ciclos

  const plan = [];
  for (const id of order) {
    const ins = links.filter((e) => e.target === id && hasTest(e)).sort((a, b) => byPos(a.source, b.source));
    ins.forEach((e) => plan.push({ kind: 'edge', id: e.id }));
    const act = nodeAction(dev.find((n) => n.id === id));
    const covered = ins.some((e) => (e.data.check.type === 'http' && act === 'request') || (e.data.check.type === 'run' && act === 'run'));
    if (act && !covered) plan.push({ kind: 'node', id, action: act });
  }
  return plan.map((st, i) => ({ ...st, key: `${st.kind}:${st.id}`, index: i, state: 'queued' }));
}

const RUN_SOURCE = { schedule: 'Disparado pelo agendador', webhook: 'Disparado pelo webhook' };
function RunPanel({ run, edges, nodes, onOk, onStop, onSelect }) {
  const remote = run.source && run.source !== 'manual';
  const label = (id) => nodeName(nodes.find((n) => n.id === id));
  const done = run.steps.filter((s) => s.state === 'done');
  const ok = done.filter((s) => s.result.status === 'online').length;
  const warn = done.filter((s) => s.result.status === 'warning').length;
  const fail = done.length - ok - warn;
  const running = run.phase === 'running';
  const secs = (((run.finishedAt || Date.now()) - run.startedAt) / 1000).toFixed(1);
  const shown = run.conditions?.shown || 0;

  return html`
    <div className="run-panel nodrag nopan nowheel">
      <div className="run-head">
        ${running ? html`<span className="spinner"></span>` : html`<span className="dot" style=${{ background: fail ? STATUS_COLORS.offline : warn ? STATUS_COLORS.warning : STATUS_COLORS.online, width: 10, height: 10 }}></span>`}
        <strong>${running ? 'Executando fluxo…' : (run.cancelled ? 'Execução interrompida' : 'Execução concluída')}</strong>
        <span className="run-time">${secs}s</span>
      </div>
      ${remote && html`<div className="run-source"><${CalendarClock} size=${13} /> ${RUN_SOURCE[run.source] || 'Disparado no servidor'}${run.sourceLabel ? html`<span> · <b>${run.sourceLabel}</b></span>` : ''}
        ${run.phase === 'done' && !run.pinned && html`<span className="muted"> · fecha sozinho</span>`}</div>`}
      ${run.paused > 0 && html`<div className="run-note">⏸ ${run.paused} monitoramento(s) contínuo(s) pausado(s) — voltam ao clicar em OK.</div>`}
      <ol className="run-steps">
        ${run.steps.map((s) => {
          const st = s.state === 'done' ? s.result.status : s.state === 'running' ? 'running' : 'pending';
          let name, sub;
          if (s.kind === 'node') {
            const n = nodes.find((x) => x.id === s.id);
            name = html`<${React.Fragment}>${ACTION_NAME[s.action]} <span className="muted">${nodeName(n)}</span><//>`;
            sub = s.id;
          } else {
            const e = edges.find((x) => x.id === s.id);
            name = html`<${React.Fragment}>${e?.data?.label || (e?.data?.check?.type || '').toUpperCase()} <span className="muted">${label(e?.source)} → ${label(e?.target)}</span><//>`;
          }
          return html`<li key=${s.key} onClick=${() => onSelect(s)} title=${s.result?.detail || ''}>
            <span className=${'step-badge' + (s.kind === 'node' ? ' node-step' : '')} style=${{ background: STATUS_COLORS[st] }}>${s.index + 1}</span>
            <div className="run-step-text">
              <div className="run-step-name">${name}</div>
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
        ${run.conditions?.total > 0 && html`<span className="pill violet" title="Elementos de Condição (SE) exibidos">SE: ${shown}/${run.conditions.total} exibido(s)</span>`}
      </div>`}
      <div className="run-actions">
        ${running && !remote
          ? html`<button className="btn danger" onClick=${onStop}><${Square} size=${13} /> Parar</button>`
          : html`<button className="btn primary" onClick=${onOk}>${running ? 'Ocultar' : 'OK'}</button>`}
      </div>
    </div>`;
}

// ============================================================================
// Aplicação
// ============================================================================
function Flow() {
  const [nodes, setNodes, onNodesChangeBase] = useNodesState([]);
  const [guides, setGuides] = useState({ v: null, h: null, bars: [] });
  const nodesRef = useRef([]);
  nodesRef.current = nodes;
  const [snapGuides, setSnapGuides] = useState(() => { try { return localStorage.getItem('ld-guides') !== '0'; } catch { return true; } });
  useEffect(() => { try { localStorage.setItem('ld-guides', snapGuides ? '1' : '0'); } catch { /* sem storage */ } }, [snapGuides]);
  const onNodesChange = useCallback((changes) => {
    if (!canEditRef.current) {                       // só visualização: pode selecionar, não mexer
      changes = changes.filter((c) => c.type === 'select' || c.type === 'dimensions');
      if (!changes.length) return;
    }
    // arrastando UM elemento → guias de alinhamento + encaixe (Alt desliga temporariamente)
    const drag = changes.length === 1 && changes[0].type === 'position' && changes[0].dragging && changes[0].position;
    if (drag && snapGuides && !window.__altDown) {
      const res = alignGuides(changes[0], nodesRef.current, window.__ldZoom || 1);
      if (res) {
        changes = [{ ...changes[0], position: res.position }];
        const bk = JSON.stringify(res.bars || []);
        setGuides((g) => (g.v === res.v && g.h === res.h && g.bk === bk ? g : { v: res.v, h: res.h, bars: res.bars || [], bk }));
      }
    } else {
      // ao soltar: mantém o encaixe da guia (senão a grade puxaria de volta)
      const drop = changes.length === 1 && changes[0].type === 'position' && changes[0].dragging === false && changes[0].position;
      if (drop && snapGuides && !window.__altDown) {
        const res = alignGuides(changes[0], nodesRef.current, window.__ldZoom || 1);
        if (res) changes = [{ ...changes[0], position: res.position }];
      }
      setGuides((g) => (g.v === null && g.h === null && !g.bars?.length ? g : { v: null, h: null, bars: [] }));
    }
    onNodesChangeBase(changes);
  }, [onNodesChangeBase, snapGuides]);
  const [edges, setEdges, onEdgesChangeBase] = useEdgesState([]);
  const onEdgesChange = useCallback((changes) => {
    if (!canEditRef.current) changes = changes.filter((c) => c.type === 'select');
    if (changes.length) onEdgesChangeBase(changes);
  }, [onEdgesChangeBase]);
  const [results, setResults] = useState({});
  const [nodeResults, setNodeResults] = useState({});
  const [me, setMe] = useState(null);
  const [modal, setModal] = useState(null);          // 'users' | 'password'
  const [board, setBoard] = useState(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [showMap, setShowMap] = useState(() => { try { return localStorage.getItem('ld-minimap') === '1'; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem('ld-minimap', showMap ? '1' : '0'); } catch { /* sem storage */ } }, [showMap]);
  const [triggers, setTriggers] = useState({});      // agendadores: próxima execução, histórico
  const [trigTick, setTrigTick] = useState(0);
  useEffect(() => { fetch('/api/auth/me').then((r) => r.json()).then((u) => u?.email && setMe(u)).catch(() => {}); }, []);
  useEffect(() => { fetch('/api/triggers').then((r) => r.json()).then((t) => t && !t.error && setTriggers(t)).catch(() => {}); }, [trigTick]);
  useEffect(() => { document.title = `${board?.name || 'Quadro'} · Live Diagram`; }, [board?.name]);
  const [selected, setSelected] = useState(null); // {type:'node'|'edge', id}
  const [loaded, setLoaded] = useState(false);
  const [wsOnline, setWsOnline] = useState(false);
  const [run, setRun] = useState(null); // execução: { phase, steps, paused, startedAt, finishedAt, source: 'manual' | 'schedule' | 'webhook' }
  const cancelRun = useRef(false);
  const runRef = useRef(null);
  runRef.current = run;
  const autoClose = useRef(null);
  // colaboração
  const [shareOpen, setShareOpen] = useState(false);
  // barra lateral (como no Miro): lembra se ficou aberta
  const [sideOpen, setSideOpen] = useState(() => { try { return localStorage.getItem('ld-side-open') === '1'; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem('ld-side-open', sideOpen ? '1' : '0'); } catch { /* sem storage */ } }, [sideOpen]);
  const [presence, setPresence] = useState([]);
  const [cursors, setCursors] = useState({});        // cid → { name, x, y, sel }
  const canEdit = !board || ['owner', 'edit', 'admin'].includes(board.access);
  const canEditRef = useRef(true);
  canEditRef.current = canEdit;
  const meRef = useRef(null);
  meRef.current = me;
  const wsRef = useRef(null);
  const joined = useRef(false);
  const synced = useRef(null);                       // o que o servidor já tem (para enviar só o que mudou)
  const syncTimer = useRef(null);
  const { screenToFlowPosition, setViewport, getViewport } = useReactFlow();
  useEffect(() => {
    const down = (e) => { if (e.key === 'Alt') window.__altDown = true; };
    const up = (e) => { if (e.key === 'Alt') window.__altDown = false; };
    window.addEventListener('keydown', down); window.addEventListener('keyup', up);
    window.addEventListener('blur', () => { window.__altDown = false; });
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);
  const wrapper = useRef(null);
  const fileInput = useRef(null);

  // ---------- carregar diagrama salvo ----------
  useEffect(() => {
    fetch(`/api/boards/${encodeURIComponent(BOARD_ID)}/diagram`).then((r) => {
      if (r.status === 404) { location.href = '/'; throw new Error('quadro não encontrado'); }
      return r.json();
    }).then((d) => {
      setBoard(d.board || null);
      setNodes(d.nodes || []);
      setEdges(d.edges || []);
      synced.current = mapOf(d.nodes || [], d.edges || []);
      setResults(d.results || {});
      setNodeResults(d.nodeResults || {});
      if (d.viewport) setViewport(d.viewport);
      setLoaded(true);
    }).catch(() => setLoaded(true));
  }, []);

  // ---------- salvar / sincronizar (tempo real) ----------
  // A cada ~0,1 s envia só os nós/conexões que mudaram. Pelo WebSocket quando conectado
  // (os outros recebem na hora); senão por HTTP. O servidor grava o arquivo do quadro.
  const sendPatch = (patch, onFail) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === 1 && joined.current) { ws.send(JSON.stringify({ type: 'patch', bid: BOARD_ID, ...patch })); return; }
    fetch(`/api/boards/${encodeURIComponent(BOARD_ID)}/patch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT_ID }, body: JSON.stringify(patch),
    }).then((r) => { if (!r.ok && r.status !== 403) throw new Error(r.status); }).catch(() => onFail?.());
  };
  const flushSync = () => {
    clearTimeout(syncTimer.current);
    syncTimer.current = null;
    if (!synced.current || !canEditRef.current) return;
    const { nodes: nds, edges: eds } = latest.current;
    const cur = mapOf(nds, eds);
    const prev = synced.current;
    const patch = {};
    for (const [k, key] of [['n', 'nodes'], ['e', 'edges']]) {
      const put = [], del = [];
      for (const [id, str] of cur[k]) if (prev[k].get(id) !== str) put.push(JSON.parse(str));
      for (const id of prev[k].keys()) if (!cur[k].has(id)) del.push(id);
      if (put.length || del.length) patch[key] = { put, del };
    }
    if (!patch.nodes && !patch.edges) return;
    synced.current = cur;
    sendPatch(patch, () => {
      // servidor fora do ar: devolve esses itens para "pendente" e tenta de novo
      for (const [k, key] of [['n', 'nodes'], ['e', 'edges']]) {
        for (const it of patch[key]?.put || []) { if (prev[k].has(it.id)) synced.current[k].set(it.id, prev[k].get(it.id)); else synced.current[k].delete(it.id); }
        for (const id of patch[key]?.del || []) synced.current[k].set(id, prev[k].get(id));
      }
      if (!syncTimer.current) syncTimer.current = setTimeout(flushSync, 2000);
    });
  };
  useEffect(() => {
    if (!loaded || !canEdit) return;
    if (!syncTimer.current) syncTimer.current = setTimeout(flushSync, 100);
  }, [nodes, edges, loaded]);
  useEffect(() => {
    const bye = () => flushSync();
    window.addEventListener('beforeunload', bye);
    return () => window.removeEventListener('beforeunload', bye);
  }, []);
  const viewTimer = useRef(null);
  const saveViewport = () => {
    if (!canEditRef.current) return;
    clearTimeout(viewTimer.current);
    viewTimer.current = setTimeout(() => sendPatch({ viewport: getViewport() }), 800);
  };

  // alteração feita por outra pessoa
  const applyRemote = (msg) => {
    for (const [k, key] of [['n', 'nodes'], ['e', 'edges']]) {
      const part = msg[key];
      if (!part) continue;
      for (const base of [synced.current, history.current.last]) {     // não reenviar nem entrar no desfazer
        if (!base) continue;
        (part.del || []).forEach((id) => base[k].delete(id));
        (part.put || []).forEach((it) => base[k].set(it.id, elStr(it)));
      }
    }
    if (msg.nodes) { latest.current = { ...latest.current, nodes: mergeRemote(latest.current.nodes, msg.nodes) }; setNodes((nds) => mergeRemote(nds, msg.nodes)); }
    if (msg.edges) { latest.current = { ...latest.current, edges: mergeRemote(latest.current.edges, msg.edges) }; setEdges((eds) => mergeRemote(eds, msg.edges)); }
  };
  const replaceAll = (nds, eds) => {
    synced.current = mapOf(nds, eds);
    history.current = { past: [], future: [], last: mapOf(nds, eds), skip: false };
    latest.current = { nodes: nds, edges: eds };
    setNodes(nds); setEdges(eds);
    setHistVer((v) => v + 1);
  };
  const resync = () => {
    flushSync();                                       // primeiro envia o que ficou pendente
    setTimeout(() => fetch(`/api/boards/${encodeURIComponent(BOARD_ID)}/diagram`).then((r) => r.json())
      .then((d) => { if (d.nodes) replaceAll(d.nodes, d.edges || []); }).catch(() => {}), 300);
  };

  // ---------- execução disparada no servidor (agendador / webhook): mesma animação do ▶ ----------
  const finishRunState = (r, cancelled) => {
    const { nodes: nds, edges: eds } = latest.current;
    const byKey = Object.fromEntries(r.steps.map((s) => [s.key, s]));
    const get = (id) => {
      const own = byKey[`node:${id}`]?.result;
      if (own) return own;
      const ins = eds.filter((e) => testedNodeId(e) === id).map((e) => byKey[`edge:${e.id}`]?.result).filter(Boolean);
      return ins.find((x) => x.code != null) || ins[ins.length - 1] || null;
    };
    const conds = nds.filter((n) => n.type === 'condition');
    const shown = conds.filter((n) => condVisible(n.data, get) === true).length;
    return { ...r, phase: 'done', finishedAt: Date.now(), cancelled, conditions: { total: conds.length, shown } };
  };
  const onFlowMessage = (msg) => {
    if (msg.phase === 'start') {
      const cur = runRef.current;
      if (cur && (cur.source === 'manual' || cur.phase === 'running')) return;   // não atrapalha outra execução na tela
      clearTimeout(autoClose.current);
      setSelected(null);
      setRun({ phase: 'running', source: msg.source?.kind || 'schedule', sourceLabel: msg.source?.label, runId: msg.runId,
        paused: 0, startedAt: Date.now(), steps: (msg.steps || []).map((st, i) => ({ ...st, key: `${st.kind}:${st.id}`, index: i, state: 'queued' })) });
      return;
    }
    if (msg.phase === 'step') {
      setRun((r) => (r && r.runId === msg.runId
        ? { ...r, steps: r.steps.map((st) => (st.index === msg.index ? { ...st, state: msg.state, result: msg.result } : st)) } : r));
    }
    if (msg.phase === 'end') {
      setRun((r) => (r && r.runId === msg.runId ? finishRunState(r, false) : r));
      clearTimeout(autoClose.current);
      autoClose.current = setTimeout(() => setRun((r) => (r && r.runId === msg.runId && r.phase === 'done' && !r.pinned ? null : r)), 8000);
    }
  };

  // ---------- WebSocket: status ao vivo ----------
  useEffect(() => {
    let ws, retry, keepAlive, closed = false;
    const connect = () => {
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
      wsRef.current = ws;
      ws.onopen = () => {
        setWsOnline(true);
        ws.send(JSON.stringify({ type: 'join', bid: BOARD_ID, cid: CLIENT_ID }));
        keepAlive = setInterval(() => ws.readyState === 1 && ws.send('ping'), 20000);
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.bid && msg.bid !== BOARD_ID) return;
        if (msg.type === 'snapshot') {
          setResults(msg.results || {}); setNodeResults(msg.nodeResults || {});
          const again = joined.current === null;            // reconectou: pega o que os outros mudaram nesse meio tempo
          joined.current = true;
          if (again) resync(); else flushSync();
        }
        if (msg.type === 'node') setNodeResults((r) => ({ ...r, [msg.nodeId]: msg.result }));
        if (msg.type === 'schedules') setTrigTick((t) => t + 1);
        if (msg.type === 'status') setResults((r) => ({ ...r, [msg.edgeId]: msg.result }));
        if (msg.type === 'patch') applyRemote(msg);
        if (msg.type === 'diagram') replaceAll(msg.nodes || [], msg.edges || []);
        if (msg.type === 'flow') onFlowMessage(msg);
        if (msg.type === 'board' && msg.name) setBoard((b) => (b ? { ...b, name: msg.name } : b));
        if (msg.type === 'presence') {
          setPresence(msg.users || []);
          const alive = new Set((msg.users || []).map((u) => u.cid));
          setCursors((c) => Object.fromEntries(Object.entries(c).filter(([cid]) => alive.has(cid))));
        }
        if (msg.type === 'cursor') setCursors((c) => ({ ...c, [msg.cid]: { name: msg.name, x: msg.x, y: msg.y, sel: msg.sel || [] } }));
        if (msg.type === 'error' && msg.error) console.warn(msg.error);
        if (msg.type === 'logout') { alert(msg.error || 'Sua sessão foi encerrada.'); location.href = '/login'; return; }
        if (msg.type === 'access' && (msg.email === '*' || msg.email === meRef.current?.email)) {
          if (!msg.access) { alert(msg.email === '*' ? 'Este quadro foi excluído.' : 'Seu acesso a este quadro foi removido.'); location.href = '/'; return; }
          setBoard((b) => (b ? { ...b, access: msg.access } : b));
        }
      };
      ws.onclose = (ev) => {
        if (joined.current) joined.current = null;          // null = já esteve conectado (reconexão)
        setWsOnline(false); clearInterval(keepAlive);
        if (ev.code === 4401) { location.href = '/login'; return; }
        if (!closed) retry = setTimeout(connect, 2000);
      };
    };
    connect();
    return () => { closed = true; clearTimeout(retry); clearInterval(keepAlive); ws && ws.close(); };
  }, []);

  const runMap = useMemo(() => (run ? Object.fromEntries(run.steps.filter((s) => s.kind === 'edge').map((s) => [s.id, s])) : null), [run]);
  const nodeRun = useMemo(() => (run ? Object.fromEntries(run.steps.filter((s) => s.kind === 'node').map((s) => [s.id, s])) : null), [run]);

  // status de cada nó = pior status entre as conexões que chegam nele e a requisição/execução
  // do próprio nó (ex.: login com 401 → amarelo). Durante o Executar fluxo usa o resultado da execução.
  const nodeStatus = useMemo(() => {
    const rank = { online: 1, warning: 2, offline: 3, error: 3 };
    const out = {};
    const add = (id, s) => { if (s && rank[s] && (!out[id] || rank[s] > rank[out[id]])) out[id] = s; };
    for (const e of edges) {
      if (runMap) add(testedNodeId(e), runMap[e.id]?.state === 'done' ? runMap[e.id].result.status : null);
      else add(testedNodeId(e), isMonitored(e) && results[e.id] ? results[e.id].status : null);
    }
    if (nodeRun) Object.values(nodeRun).forEach((st) => st.state === 'done' && add(st.id, st.result.status));
    else Object.entries(nodeResults).forEach(([id, r]) => add(id, r?.status));
    return out;
  }, [edges, results, runMap, nodeRun, nodeResults]);

  // resultado de um nó para as Condições (SE): a ação do próprio nó ou a última conexão que chega nele
  const resultFor = (id, edgeRes, ownRes) => {
    if (ownRes) return ownRes;
    const ins = edges.filter((e) => testedNodeId(e) === id).map((e) => edgeRes(e.id)).filter(Boolean);
    return ins.find((r) => r.code != null) || ins[ins.length - 1] || null;
  };
  const runResultFor = useCallback((id) => {
    if (!run) return null;
    const own = nodeRun[id]?.state === 'done' ? nodeRun[id].result : null;
    return resultFor(id, (eid) => (runMap[eid]?.state === 'done' ? runMap[eid].result : null), own);
  }, [run, edges]);
  const lastResultFor = useCallback((id) => resultFor(id, (eid) => results[eid], nodeResults[id]), [edges, results, nodeResults]);

  // ---------- executar fluxo (play) ----------
  const setMonitorPaused = (paused) => fetch('/api/monitor', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paused, ttl: 120 }),
  }).catch(() => {});

  const runFlow = async () => {
    if (!canEdit || (run && (run.source === 'manual' || run.phase === 'running'))) return;
    clearTimeout(autoClose.current);
    flushSync();
    const order = executionPlan(nodes, edges);
    if (!order.length) { alert('Nada para executar: configure um teste nas conexões ou uma requisição / código / query nos nós.'); return; }

    // 1) pausa os monitoramentos contínuos ativos (as flags das conexões não são alteradas,
    //    então ao retomar voltam exatamente os que estavam ativos)
    const paused = edges.filter(isMonitored).length;
    if (paused) await setMonitorPaused(true);

    // 2) executa cada conexão na ordem do fluxo
    cancelRun.current = false;
    setSelected(null);
    setRun({ phase: 'running', source: 'manual', steps: order, paused, startedAt: Date.now() });
    const update = (fn) => setRun((r) => r && { ...r, steps: r.steps.map(fn) });

    for (let i = 0; i < order.length; i++) {
      if (cancelRun.current) {
        update((s) => (s.index >= i ? { ...s, state: 'cancelled' } : s));
        break;
      }
      update((s) => (s.index === i ? { ...s, state: 'running' } : s));
      let result;
      const step = order[i];
      try {
        if (step.kind === 'edge') {
          result = await postJson('/api/check', { edge: edges.find((e) => e.id === step.id), nodes, edges });
        } else {
          const node = nodes.find((n) => n.id === step.id);
          result = await postJson(step.action === 'request' ? '/api/node/request' : '/api/node/run', { node, nodes, edges });
        }
      } catch (err) {
        result = { status: 'error', label: 'ERRO', detail: err?.message || String(err) };
      }
      update((s) => (s.index === i ? { ...s, state: 'done', result } : s));
    }

    // 3) fica na tela com o resultado até o usuário clicar em OK
    setRun((r) => (r ? finishRunState(r, cancelRun.current) : r));
  };

  // 4) OK: fecha a execução e retoma os monitoramentos que estavam ativos
  const finishRun = () => {
    clearTimeout(autoClose.current);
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
    if (item.kind === 'condition') {
      const node = {
        id: uid('c'), type: 'condition', position, width: 180, height: 110,
        data: { kind: 'condition', label: 'Condição', content: 'text', text: '✅ Mensagem enviada!', fontSize: 18,
                rules: [{ node: '', field: 'code', op: 'eq', value: '200' }], join: 'and', ...(item.defaults || {}) },
      };
      setNodes((nds) => nds.concat(node));
      setSelected({ type: 'node', id: node.id });
      return;
    }
    const def = KINDS[item.kind];
    const extra = item.kind === 'webhook' ? { hookToken: newToken(), onReceive: 'downstream', enabled: true }
      : item.kind === 'schedule' ? { enabled: false, mode: 'weekly', time: '08:00', days: [0, 1, 2, 3, 4], every: 15, unit: 'min', target: 'downstream' }
      : item.kind === 'repository' ? { mode: 'copy', conflict: 'version' } : {};
    const node = {
      id: uid('n'), type: 'device', position,
      data: { kind: item.kind, label: item.label || def.name, ...extra, ...(item.defaults || {}) },
    };
    setNodes((nds) => nds.concat(node));
    setSelected({ type: 'node', id: node.id });
  }, []);

  // ---------- desfazer / refazer (Ctrl+Z / Ctrl+Y), igual ao Miro ----------
  // Cada passo guarda só os elementos que VOCÊ alterou ([id, antes, depois]). Assim o Ctrl+Z
  // desfaz a sua alteração sem desfazer o que outra pessoa fez no mesmo quadro.
  const history = useRef({ past: [], future: [], last: null, skip: false });
  const [, setHistVer] = useState(0);
  const latest = useRef({ nodes, edges });
  latest.current = { nodes, edges };
  const curMap = useMemo(() => (loaded ? mapOf(nodes, edges) : null), [nodes, edges, loaded]);
  const commitHistory = () => {
    const h = history.current;
    const cur = mapOf(latest.current.nodes, latest.current.edges);
    if (h.last === null) { h.last = cur; return false; }
    const ch = changesBetween(h.last, cur);
    if (!ch) return false;
    h.past.push(ch);
    if (h.past.length > 100) h.past.shift();
    h.future = [];
    h.last = cur;
    setHistVer((v) => v + 1);
    return true;
  };
  useEffect(() => {
    if (!loaded) return;
    const h = history.current;
    if (h.skip) { h.skip = false; h.last = curMap; return; }
    if (nodes.some((n) => n.dragging || n.resizing)) return;     // grava só quando soltar
    const t = setTimeout(commitHistory, 300);
    return () => clearTimeout(t);
  }, [nodes, edges, loaded]);
  const restoreChange = (ch, idx) => {
    history.current.skip = true;
    setNodes((nds) => applyEls(nds, ch.n, idx));
    setEdges((eds) => applyEls(eds, ch.e, idx));
    setSelected(null);
    setHistVer((v) => v + 1);
  };
  const undo = () => {
    if (!canEditRef.current) return;
    const h = history.current;
    commitHistory();                         // guarda a última alteração ainda pendente
    const ch = h.past.pop();
    if (!ch) return;
    h.future.push(ch);
    restoreChange(ch, 1);
  };
  const redo = () => {
    if (!canEditRef.current) return;
    const h = history.current;
    const ch = h.future.pop();
    if (!ch) return;
    h.past.push(ch);
    restoreChange(ch, 2);
  };
  const pendingUndo = !!(curMap && history.current.last && changesBetween(history.current.last, curMap));
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;   // texto tem o próprio Ctrl+Z
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); redo(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // comentário vazio some ao clicar fora dele
  useEffect(() => {
    if (nodes.some((n) => n.type === 'comment' && !n.selected && !(n.data.messages || []).length)) {
      setNodes((nds) => nds.filter((n) => !(n.type === 'comment' && !n.selected && !(n.data.messages || []).length)));
    }
  }, [nodes]);
  const [showComments, setShowComments] = useState(true);
  const openComments = nodes.filter((n) => n.type === 'comment' && !n.data.resolved && (n.data.messages || []).length).length;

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
    if (tool === 'select' || tool === 'pen' || !canEdit) return;
    const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    if (tool === 'image') { pickImage(pos); setTool('select'); return; }
    if (tool === 'comment') {
      setShowComments(true);
      addBoardNode({ id: uid('m'), type: 'comment', position: { x: pos.x, y: pos.y - 32 }, zIndex: 1000, data: { messages: [], resolved: false } });
      setTool('select');
      return;
    }
    const node = createBoardNode(tool, pos);
    if (node) addBoardNode(node);
    setTool('select');
  };

  // colar imagem (Ctrl+V)
  useEffect(() => {
    const onPaste = (e) => {
      if (!canEditRef.current || e.target.closest?.('input, textarea, [contenteditable]')) return;
      const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
      if (file) { e.preventDefault(); insertImage(file); }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });

  // atalhos de teclado (iguais ao Miro)
  useEffect(() => {
    const keys = { v: 'select', f: 'frame', n: 'sticky', t: 'text', s: 'shape:rect', p: 'pen', c: 'comment' };
    const onKey = (e) => {
      if (!canEditRef.current || e.ctrlKey || e.metaKey || e.altKey || e.target.closest?.('input, textarea, select, [contenteditable]')) return;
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
    if (!canEditRef.current) return;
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
    if (params.source === params.target || !canEditRef.current) return;
    const target = nodes.find((n) => n.id === params.target);
    const source = nodes.find((n) => n.id === params.source);
    const edge = {
      ...params, id: uid('e'), type: 'status',
      // destino que não é equipamento (sticky, forma, imagem…) não recebe teste
      data: { label: '', check: { enabled: false, type: target?.type === 'device' ? suggestCheck(target?.data.kind, target?.data, source?.data?.kind) : 'none', interval: 10, timeout: 3 } },
    };
    setEdges((eds) => addEdge(edge, eds));
    setSelected({ type: 'edge', id: edge.id });
  }, [nodes]);

  // ---------- edição ----------
  const updateNode = (id, patch) => canEditRef.current && setNodes((nds) => nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)));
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
  const updateEdge = (id, patch) => canEditRef.current && setEdges((eds) => eds.map((e) => (e.id === id ? { ...e, data: { ...e.data, ...patch } } : e)));
  const deleteNode = (id) => {
    setNodes((nds) => nds.filter((n) => n.id !== id));
    setEdges((eds) => eds.filter((e) => e.source !== id && e.target !== id));
    setSelected(null);
  };
  const deleteEdge = (id) => { setEdges((eds) => eds.filter((e) => e.id !== id)); setSelected(null); };
  const duplicateNode = (node) => {
    if (node.type === 'condition') {
      setNodes((nds) => nds.concat({ ...node, id: uid('c'), selected: false, position: { x: node.position.x + 40, y: node.position.y + 40 },
        data: { ...node.data, label: `${node.data.label || 'Condição'} (cópia)` } }));
      return;
    }
    const { label, ...rest } = node.data;
    if (rest.hookToken) rest.hookToken = newToken();     // cada webhook tem a própria URL
    createNode({ kind: node.data.kind, label: `${label} (cópia)`, defaults: rest },
      { x: node.position.x + 40, y: node.position.y + 40 });
  };

  const testEdge = async (edge) => {
    setResults((r) => ({ ...r, [edge.id]: undefined }));
    const res = await fetch('/api/check', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ edge, nodes, edges }),
    }).then((r) => r.json());
    setResults((r) => ({ ...r, [edge.id]: res }));
  };

  // ---------- exportar / importar ----------
  const exportJson = () => {
    const blob = new Blob([JSON.stringify({ nodes, edges }, null, 2)], { type: 'application/json' });
    const fname = (board?.name || 'quadro').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w-]+/g, '-').toLowerCase();
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${fname}.json` });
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
    if (confirm('Apagar tudo deste quadro? (Ctrl+Z desfaz)')) { setNodes([]); setEdges([]); setSelected(null); }
  };

  const renameBoard = (name) => apiSend('PATCH', `/api/boards/${encodeURIComponent(BOARD_ID)}`, { name }).then(setBoard).catch((e) => alert(e.message));
  const boardAction = async (id) => {
    if (id === 'rename') { const n = prompt('Nome do quadro:', board?.name || ''); if (n?.trim()) renameBoard(n.trim()); }
    if (id === 'duplicate') { const b = await apiSend('POST', `/api/boards/${encodeURIComponent(BOARD_ID)}/duplicate`).catch((e) => alert(e.message)); if (b?.id) location.href = `/board/${b.id}`; }
    if (id === 'share') setShareOpen(true);
    if (id === 'export') exportJson();
    if (id === 'import') fileInput.current.click();
    if (id === 'clear') clearAll();
    if (id === 'home') location.href = '/';
    if (id === 'delete' && confirm(`Excluir o quadro "${board?.name}"? Não dá para desfazer.`)) {
      await apiSend('DELETE', `/api/boards/${encodeURIComponent(BOARD_ID)}`).then(() => { location.href = '/'; }).catch((e) => alert(e.message));
    }
  };
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') setToolsOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---------- presença: cursores e seleção das outras pessoas ----------
  const remoteSel = useMemo(() => {
    const out = {};
    for (const c of Object.values(cursors)) for (const id of c.sel || []) (out[id] ||= []).push({ name: (c.name || '').split(' ')[0], color: avatarColor(c.name) });
    return out;
  }, [cursors]);
  const selIds = nodes.filter((n) => n.selected).map((n) => n.id);
  const selKey = selIds.join(',');
  const lastCursor = useRef({ t: 0, x: null, y: null });
  const sendCursor = (x, y) => {
    lastCursor.current = { ...lastCursor.current, x, y };
    const ws = wsRef.current;
    if (!ws || ws.readyState !== 1 || !joined.current || presence.length < 2) return;
    ws.send(JSON.stringify({ type: 'cursor', x, y, sel: selIds }));
  };
  useEffect(() => { sendCursor(lastCursor.current.x, lastCursor.current.y); }, [selKey, presence.length]);
  const onCanvasPointerMove = (e) => {
    const now = Date.now();
    if (now - lastCursor.current.t < 40 || presence.length < 2) return;
    lastCursor.current.t = now;
    const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    sendCursor(Math.round(p.x), Math.round(p.y));
  };

  const selectEdge = useCallback((id) => setSelected({ type: 'edge', id }), []);
  const selNode = selected?.type === 'node' ? nodes.find((n) => n.id === selected.id) : null;
  const selEdge = selected?.type === 'edge' ? edges.find((e) => e.id === selected.id) : null;

  return html`
    <${StatusCtx.Provider} value=${{ results, nodeStatus, selectEdge, runMap, nodeRun, runActive: !!run, runResultFor, allNodes: nodes, me, triggers, remoteSel, readOnly: !canEdit }}>
      <div className=${'layout' + (canEdit ? '' : ' readonly') + (sideOpen ? ' side-open' : '')}>
        ${sideOpen && html`<${BoardSidebar} boardId=${BOARD_ID} onClose=${() => setSideOpen(false)} />`}
        <main className=${'canvas tool-' + tool.split(':')[0] + (showComments ? '' : ' hide-comments')} ref=${wrapper}
              onPointerMove=${onCanvasPointerMove} onPointerLeave=${() => presence.length > 1 && sendCursor(null, null)}>
          ${canEdit && html`<${BoardTools} tool=${tool} setTool=${(t) => { setTool(t); }} pen=${pen} setPen=${setPen} onImage=${() => pickImage()}
            toolsOpen=${toolsOpen} onTools=${() => setToolsOpen(!toolsOpen)}
            onUndo=${undo} onRedo=${redo} canUndo=${history.current.past.length > 0 || pendingUndo} canRedo=${history.current.future.length > 0} />`}
          ${canEdit && toolsOpen && html`<${ToolsFlyout} onAdd=${addAtCenter} onClose=${() => setToolsOpen(false)} />`}
          ${tool === 'pen' && html`<${PenOverlay} pen=${pen} screenToFlowPosition=${screenToFlowPosition}
              onStroke=${(n) => setNodes((nds) => nds.concat(n))} />`}
          <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" ref=${imageInput} style=${{ display: 'none' }}
                 onChange=${(e) => { insertImage(e.target.files[0], imagePos.current); e.target.value = ''; }} />
          <input type="file" accept=".json" ref=${fileInput} style=${{ display: 'none' }} onChange=${importJson} />
          <${ReactFlow}
            nodes=${nodes} edges=${edges}
            onNodesChange=${onNodesChange} onEdgesChange=${onEdgesChange}
            onConnect=${onConnect} onDrop=${onDrop} onDragOver=${onDragOver}
            onReconnect=${onReconnect} reconnectRadius=${14}
            onNodeClick=${(e, n) => (tool !== 'select' && tool !== 'pen' ? onPaneClick(e) : setSelected({ type: 'node', id: n.id }))}
            onEdgeClick=${(_, e) => setSelected({ type: 'edge', id: e.id })}
            onPaneClick=${onPaneClick}
            onNodeDragStart=${onNodeDragStart} onNodeDrag=${onNodeDrag} onNodeDragStop=${() => { frameDrag.current = null; }}
            selectionOnDrag=${tool === 'select'} panOnDrag=${tool === 'select' ? [1, 2] : true}
            selectionMode=${SelectionMode.Partial} multiSelectionKeyCode=${['Shift', 'Control', 'Meta']}
            panActivationKeyCode="Space" onPaneContextMenu=${(e) => e.preventDefault()}
            elevateNodesOnSelect=${false}
            onNodesDelete=${() => setSelected(null)} onEdgesDelete=${() => setSelected(null)}
            onMove=${(_, vp) => { window.__ldZoom = vp.zoom; }}
            onMoveEnd=${(_, vp) => { window.__ldZoom = vp.zoom; if (loaded) saveViewport(); }}
            nodesDraggable=${canEdit} nodesConnectable=${canEdit} edgesReconnectable=${canEdit}
            nodeTypes=${nodeTypes} edgeTypes=${edgeTypes}
            connectionMode=${ConnectionMode.Loose}
            defaultEdgeOptions=${{ type: 'status' }}
            connectionLineStyle=${{ stroke: '#6366f1', strokeWidth: 2 }}
            deleteKeyCode=${canEdit ? ['Delete', 'Backspace'] : null}
            snapToGrid=${true} snapGrid=${[10, 10]}
            minZoom=${0.02} maxZoom=${4}
            proOptions=${{ hideAttribution: true }}
          >
            <${Background} variant=${BackgroundVariant.Lines} gap=${24} lineWidth=${1} color="#e4e4e7" />
            <${GuideLines} v=${guides.v} h=${guides.h} bars=${guides.bars} />
            <${CursorsLayer} cursors=${cursors} />
            ${showMap && html`<${MiniMap} pannable zoomable className="minimap" nodeColor=${(n) => (n.type === 'device' ? colorFor(n.data.kind, n.data) : n.type === 'condition' ? '#c4b5fd' : n.type === 'comment' ? '#fbbf24' : boardMiniColor(n))} position="bottom-right" />`}
            <${Panel} position="top-left" className="float-panel">
              <${BoardHeader} board=${board} onRename=${renameBoard} onAction=${boardAction} canEdit=${canEdit} sideOpen=${sideOpen} onSide=${() => setSideOpen(true)} />
            <//>
            <${Panel} position="top-right" className="float-panel">
              <div className="actions-card">
                <span className=${'ws ' + (wsOnline ? 'on' : 'off')} title=${wsOnline ? 'Conectado ao servidor' : 'Sem conexão com o servidor'}></span>
                <span className="pill green" title="Conexões online">${counts.online}</span>
                ${counts.warning > 0 && html`<span className="pill amber" title="Atenção">${counts.warning}</span>`}
                <span className="pill red" title="Conexões offline">${counts.offline}</span>
                ${run?.paused > 0 && html`<span className="pill slate" title="Monitoramento contínuo pausado durante a execução">⏸</span>`}
                <span className="ac-sep"></span>
                <button className=${'ac-btn' + (showComments ? '' : ' off')} onClick=${() => setShowComments(!showComments)}
                  title=${showComments ? 'Ocultar comentários' : 'Mostrar comentários'}>
                  <${MessageCircle} size=${18} />${openComments > 0 && html`<span className="ac-count">${openComments}</span>`}</button>
                <button className="ac-play" onClick=${runFlow} disabled=${!canEdit || (!!run && (run.source === 'manual' || run.phase === 'running'))}
                  title=${canEdit ? 'Executar fluxo: roda conexões, requisições, códigos e queries na ordem das setas' : 'Você tem acesso só de visualização'}>
                  <${Play} size=${15} fill="currentColor" /> <span>Executar fluxo</span></button>
                <span className="ac-sep"></span>
                <${PresenceStack} users=${presence} me=${CLIENT_ID} />
                <button className="ac-share" onClick=${() => setShareOpen(true)} title="Compartilhar este quadro com outras pessoas">
                  <${Share2} size=${15} /> <span>Compartilhar</span></button>
                ${me && html`<${UserMenu} me=${me} onOpen=${setModal} />`}
              </div>
            <//>
            <${Panel} position="bottom-right" className="float-panel"><${ZoomBar} showMap=${showMap} setShowMap=${setShowMap} snapGuides=${snapGuides} setSnapGuides=${setSnapGuides} /><//>
            ${run && html`<${Panel} position="top-right" className="run-wrap">
              <${RunPanel} run=${run} edges=${edges} nodes=${nodes} onOk=${finishRun}
                onStop=${() => { cancelRun.current = true; }}
                onSelect=${(st) => { setRun((r) => (r ? { ...r, pinned: true } : r)); setSelected({ type: st.kind, id: st.id }); }} />
            <//>`}
            ${tool !== 'select' && html`<${Panel} position="bottom-center" className="tool-hint">
              ${tool === 'pen' ? 'Desenhe na tela · Esc para sair da caneta' : tool === 'image' ? 'Escolha a imagem' : tool === 'comment' ? 'Clique onde quer comentar · Esc cancela' : 'Clique na tela para inserir · Esc cancela'}
            <//>`}
            ${loaded && canEdit && nodes.length === 0 && !toolsOpen && html`
              <${Panel} position="top-center" className="empty">
                <button className="empty-btn" onClick=${() => setToolsOpen(true)}><${Plus} size=${16} /> Abrir Ferramentas para adicionar componentes</button>
              <//>`}
          <//>
        </main>
        ${modal === 'users' && me && html`<${UsersModal} me=${me} onClose=${() => setModal(null)} />`}
        ${modal === 'password' && html`<${PasswordModal} onClose=${() => setModal(null)} />`}
        ${shareOpen && html`<${ShareModal} boardId=${BOARD_ID} onClose=${() => setShareOpen(false)} />`}
        ${selNode?.type === 'condition' && html`<${ConditionPanel} key=${selNode.id} node=${selNode} nodes=${nodes}
            getLastResult=${lastResultFor} onChange=${(p) => updateNode(selNode.id, p)}
            onSize=${(w, h) => setNodes((nds) => nds.map((n) => (n.id === selNode.id ? { ...n, width: w, height: h, style: { ...(n.style || {}), width: w, height: h } } : n)))}
            onDelete=${() => deleteNode(selNode.id)} onDuplicate=${() => duplicateNode(selNode)} onClose=${() => setSelected(null)} />`}
        ${selNode?.type === 'device' && html`<${NodePanel} key=${selNode.id} node=${selNode} nodes=${nodes} edges=${edges} nodeResult=${nodeResults[selNode.id]}
            trigger=${triggers[selNode.id]} onTrigTick=${() => setTrigTick((t) => t + 1)}
            onChange=${(p) => updateNode(selNode.id, p)} onDelete=${() => deleteNode(selNode.id)}
            onResizable=${(on) => setNodeResizable(selNode.id, on)}
            onDuplicate=${() => duplicateNode(selNode)} onClose=${() => setSelected(null)} />`}
        ${selEdge && html`<${EdgePanel} key=${selEdge.id} edge=${selEdge} nodes=${nodes} edges=${edges} result=${results[selEdge.id]}
            onChange=${(p) => updateEdge(selEdge.id, p)} onTest=${() => testEdge(selEdge)}
            onDelete=${() => deleteEdge(selEdge.id)} onClose=${() => setSelected(null)} />`}
      </div>
    <//>`;
}

createRoot(document.getElementById('root')).render(html`<${ReactFlowProvider}><${Flow} /><//>`);
