// Tela inicial (depois do login), no estilo do "Home" do Miro:
// barra lateral, saudação, busca, "Começar algo novo" e a lista de quadros recentes.
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Plus, Home, Star, Search, Activity, LayoutGrid, List, MoreHorizontal, Pencil, Copy, Trash2, ExternalLink,
  FileUp, LayoutTemplate, UserPlus, X, FolderOpen, Users, Share2, LogOut, Eye, Shield,
  ChevronRight, ChevronDown, LayoutPanelLeft, Group, FolderInput, FolderMinus, PanelLeftClose, Menu,
} from 'lucide-react';
import htm from 'htm';
import { avatarColor, initials, apiSend, PasswordModal, UsersModal, UserMenu, ShareModal, ROLE_LABEL, Modal } from './account.js';

const html = htm.bind(React.createElement);

// Sessão expirada → tela de login
const _fetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  const r = await _fetch(...args);
  if (r.status === 401 && !String(args[0]).includes('/api/auth/')) location.href = '/login';
  return r;
};

const TEMPLATES = [
  { id: '', name: 'Quadro em branco' },
  { id: 'monitor', name: 'Monitoramento de APIs e banco' },
  { id: 'token', name: 'Login + envio com token' },
  { id: 'schedule', name: 'Rotina agendada (query → Python)' },
  { id: 'webhook', name: 'Webhook → automação' },
];

// Miniaturas dos modelos (desenhos simples, sem imagens externas)
function TemplatePreview({ id }) {
  const box = (x, y, c, w = 38, h = 22) => html`<rect x=${x} y=${y} width=${w} height=${h} rx="5" fill="#fff" stroke=${c} strokeWidth="2" />
    <rect x=${x + 5} y=${y + 6} width="10" height="10" rx="3" fill=${c} />`;
  const line = (x1, y1, x2, y2, c = '#22c55e', dash) => html`<line x1=${x1} y1=${y1} x2=${x2} y2=${y2} stroke=${c} strokeWidth="2" strokeDasharray=${dash ? '4 3' : undefined} />`;
  let body;
  if (id === 'monitor') body = html`${line(52, 60, 98, 36, '#22c55e', 1)}${line(52, 60, 98, 84, '#ef4444', 1)}${box(14, 49, '#0ea5e9')}${box(98, 25, '#8b5cf6')}${box(98, 73, '#10b981')}`;
  else if (id === 'token') body = html`${line(56, 60, 92, 60, '#22c55e', 1)}${box(18, 49, '#8b5cf6')}${box(92, 49, '#8b5cf6')}
    <circle cx="74" cy="44" r="7" fill="#fde68a" stroke="#ca8a04" strokeWidth="1.5" />`;
  else if (id === 'schedule') body = html`${line(44, 60, 62, 60, '#94a3b8')}${line(98, 60, 116, 60, '#94a3b8')}
    <rect x="10" y="49" width="34" height="22" rx="5" fill="#fff" stroke="#0ea5e9" strokeWidth="2" /><circle cx="27" cy="60" r="6" fill="none" stroke="#0ea5e9" strokeWidth="2" />
    ${box(62, 49, '#10b981', 36)}${box(116, 49, '#3776ab', 36)}`;
  else if (id === 'webhook') body = html`${line(56, 60, 96, 60, '#94a3b8')}
    <rect x="16" y="46" width="40" height="28" rx="6" fill="#ecfeff" stroke="#0891b2" strokeWidth="2" />
    <path d="M28 66 L36 52 L44 66" fill="none" stroke="#0891b2" strokeWidth="2" />${box(96, 49, '#3776ab')}`;
  else return html`<div className="tpl-blank"><${Plus} size=${30} strokeWidth=${1.6} /></div>`;
  return html`<svg viewBox="0 0 160 120" className="tpl-svg">${body}</svg>`;
}

const DAY = 86400000;
function when(ts) {
  if (!ts) return '—';
  const d = new Date(ts * 1000), now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (d.getTime() >= start) return 'Hoje';
  if (d.getTime() >= start - DAY) return 'Ontem';
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' }).replace('.', '');
}
function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite';
}

// Menu "…" pequeno (fecha ao clicar fora)
function DotMenu({ items, icon, title = 'Mais opções', className = '' }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);
  return html`<div className=${'row-menu ' + className} ref=${ref} onClick=${(e) => e.stopPropagation()}>
    <button className="icon-round sm" title=${title} onClick=${() => setOpen(!open)}>${icon || html`<${MoreHorizontal} size=${16} />`}</button>
    ${open && html`<div className="pop-menu">
      ${items.filter(Boolean).map((it, i) => (it === '-' ? html`<span key=${i} className="menu-sep"></span>`
        : html`<button key=${i} className=${it.danger ? 'danger' : ''} onClick=${() => { setOpen(false); it.onClick(); }}>${it.icon} ${it.label}</button>`))}
    </div>`}
  </div>`;
}

// ============================================================================
// Espaços (como no Miro): + Espaço em branco / + Grupo. Arraste um quadro para um espaço.
// ============================================================================
function SpacesNav({ data, view, setView, onChange }) {
  const [over, setOver] = useState(null);
  const call = (method, url, body) => apiSend(method, url, body).then((d) => onChange(d)).catch((e) => alert(e.message));
  const newItem = async (kind, group) => {
    const name = prompt(kind === 'group' ? 'Nome do grupo:' : 'Nome do espaço:', kind === 'group' ? 'Novo grupo' : 'Novo espaço');
    if (name === null) return;
    try {
      const d = await apiSend('POST', '/api/spaces', { kind, name, group });
      onChange(d);
      if (kind !== 'group') setView(`space:${d.item.id}`);
    } catch (e) { alert(e.message); }
  };
  const rename = (it) => { const n = prompt('Novo nome:', it.name); if (n?.trim()) call('PATCH', `/api/spaces/${it.id}`, { name: n.trim() }); };
  const drop = (e, sp) => {
    e.preventDefault(); setOver(null);
    const bid = e.dataTransfer.getData('text/ld-board');
    if (bid) call('POST', '/api/spaces/board', { board: bid, space: sp.id });
  };
  const space = (sp) => html`<div key=${sp.id} className=${'hs-space' + (view === `space:${sp.id}` ? ' on' : '') + (over === sp.id ? ' drop' : '')}
      onClick=${() => setView(`space:${sp.id}`)}
      onDragOver=${(e) => { if (e.dataTransfer.types.includes('text/ld-board')) { e.preventDefault(); setOver(sp.id); } }}
      onDragLeave=${() => setOver((o) => (o === sp.id ? null : o))} onDrop=${(e) => drop(e, sp)}>
    <span className="sp-ico" style=${{ background: sp.color }}>${(sp.name || '?').trim()[0]?.toUpperCase()}</span>
    <span className="sp-name">${sp.name}</span>
    <span className="hs-count">${sp.boards.length}</span>
    <${DotMenu} className="sp-menu" items=${[
      { icon: html`<${Pencil} size=${15} />`, label: 'Renomear', onClick: () => rename(sp) },
      data.groups.length > 0 && '-',
      ...data.groups.filter((g) => g.id !== sp.group).map((g) => ({ icon: html`<${FolderInput} size=${15} />`, label: `Mover para o grupo ${g.name}`,
        onClick: () => call('PATCH', `/api/spaces/${sp.id}`, { group: g.id }) })),
      sp.group && { icon: html`<${FolderMinus} size=${15} />`, label: 'Tirar do grupo', onClick: () => call('PATCH', `/api/spaces/${sp.id}`, { group: null }) },
      '-',
      { icon: html`<${Trash2} size=${15} />`, label: 'Excluir espaço (os quadros continuam)', danger: true,
        onClick: () => { if (confirm(`Excluir o espaço "${sp.name}"? Os quadros não são apagados.`)) { call('DELETE', `/api/spaces/${sp.id}`); if (view === `space:${sp.id}`) setView('home'); } } },
    ]} />
  </div>`;
  const loose = data.spaces.filter((sp) => !sp.group);
  return html`<${React.Fragment}>
    <div className="hs-label hs-label-row"><span>Espaços</span>
      <${DotMenu} className="sp-add" title="Criar espaço ou grupo" icon=${html`<${Plus} size=${16} />`} items=${[
        { icon: html`<${LayoutPanelLeft} size=${15} />`, label: 'Espaço em branco', onClick: () => newItem('space') },
        '-',
        { icon: html`<${Group} size=${15} />`, label: 'Grupo', onClick: () => newItem('group') },
      ]} />
    </div>
    <div className="hs-spaces">
      ${!data.spaces.length && !data.groups.length && html`<p className="hs-hint">Crie espaços para organizar seus quadros e arraste os quadros para dentro deles.</p>`}
      ${data.groups.map((g) => html`<div key=${g.id} className="hs-group">
        <div className="hs-group-head" onClick=${() => call('PATCH', `/api/spaces/${g.id}`, { collapsed: !g.collapsed })}>
          ${g.collapsed ? html`<${ChevronRight} size=${14} />` : html`<${ChevronDown} size=${14} />`}
          <span className="sp-name">${g.name}</span>
          <${DotMenu} className="sp-menu" items=${[
            { icon: html`<${Plus} size=${15} />`, label: 'Novo espaço neste grupo', onClick: () => newItem('space', g.id) },
            { icon: html`<${Pencil} size=${15} />`, label: 'Renomear grupo', onClick: () => rename(g) },
            '-',
            { icon: html`<${Trash2} size=${15} />`, label: 'Excluir grupo (os espaços continuam)', danger: true,
              onClick: () => confirm(`Excluir o grupo "${g.name}"? Os espaços dele continuam, fora do grupo.`) && call('DELETE', `/api/spaces/${g.id}`) },
          ]} />
        </div>
        ${!g.collapsed && html`<div className="hs-group-body">
          ${data.spaces.filter((sp) => sp.group === g.id).map(space)}
          ${!data.spaces.some((sp) => sp.group === g.id) && html`<button className="hs-ghost" onClick=${() => newItem('space', g.id)}><${Plus} size=${13} /> Novo espaço</button>`}
        </div>`}
      </div>`)}
      ${loose.map(space)}
    </div>
  <//>`;
}

function SpacePicker({ board, data, onPick, onClose }) {
  const cur = data.spaces.find((sp) => sp.boards.includes(board.id));
  return html`<${Modal} title=${`Mover "${board.name}" para um espaço`} onClose=${onClose}>
    <div className="space-pick">
      ${data.spaces.map((sp) => html`<button key=${sp.id} className=${cur?.id === sp.id ? 'on' : ''} onClick=${() => onPick(sp.id)}>
        <span className="sp-ico" style=${{ background: sp.color }}>${sp.name.trim()[0]?.toUpperCase()}</span>
        <span className="sp-name">${sp.name}${sp.group ? html`<small> · ${data.groups.find((g) => g.id === sp.group)?.name || ''}</small>` : ''}</span>
        ${cur?.id === sp.id && html`<span className="hs-count">atual</span>`}</button>`)}
      ${!data.spaces.length && html`<p className="hint">Você ainda não tem espaços. Crie em <b>Espaços → +</b> na barra lateral.</p>`}
      ${cur && html`<button className="danger" onClick=${() => onPick(null)}><${FolderMinus} size=${15} /> Tirar do espaço ${cur.name}</button>`}
    </div>
  <//>`;
}

function BoardMenu({ board, onAction }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);
  const item = (id, icon, label, danger) => html`<button className=${danger ? 'danger' : ''}
    onClick=${(e) => { e.stopPropagation(); setOpen(false); onAction(id, board); }}>${icon} ${label}</button>`;
  const canEdit = ['owner', 'edit', 'admin'].includes(board.access);
  const shared = board.access === 'edit' || board.access === 'view';
  return html`<div className="row-menu" ref=${ref} onClick=${(e) => e.stopPropagation()}>
    <button className="icon-round" title="Mais opções" onClick=${() => setOpen(!open)}><${MoreHorizontal} size=${18} /></button>
    ${open && html`<div className="pop-menu">
      ${item('open', html`<${ExternalLink} size=${15} />`, 'Abrir')}
      ${item('share', html`<${Share2} size=${15} />`, 'Compartilhar')}
      ${canEdit && item('rename', html`<${Pencil} size=${15} />`, 'Renomear')}
      ${item('duplicate', html`<${Copy} size=${15} />`, shared ? 'Duplicar para Meus projetos' : 'Duplicar')}
      ${item('space', html`<${FolderInput} size=${15} />`, 'Mover para espaço')}
      <span className="menu-sep"></span>
      ${shared ? item('leave', html`<${LogOut} size=${15} />`, 'Sair do quadro', true)
        : item('delete', html`<${Trash2} size=${15} />`, 'Excluir', true)}
    </div>`}
  </div>`;
}

function HomeApp() {
  const [me, setMe] = useState(null);
  const [boards, setBoards] = useState(null);
  const [view, setView] = useState(() => { const hv = decodeURIComponent(location.hash.slice(1)); return ['mine', 'shared', 'starred', 'all'].includes(hv) || hv.startsWith('space:') ? hv : 'home'; });
  const [spaces, setSpaces] = useState({ spaces: [], groups: [] });
  const [pickFor, setPickFor] = useState(null);
  // barra lateral recolhível (como no Miro)
  const [side, setSide] = useState(() => { try { return localStorage.getItem('ld-home-side') !== '0'; } catch { return true; } });
  useEffect(() => { try { localStorage.setItem('ld-home-side', side ? '1' : '0'); } catch { /* sem storage */ } }, [side]);
  const [shareFor, setShareFor] = useState(null);
  const [layout, setLayout] = useState(() => { try { return localStorage.getItem('ld-home-layout') || 'list'; } catch { return 'list'; } });
  const [q, setQ] = useState('');
  const [modal, setModal] = useState(null);
  const [newMenu, setNewMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const searchRef = useRef(null);
  const fileRef = useRef(null);
  const newRef = useRef(null);

  const load = () => fetch('/api/boards').then((r) => r.json()).then((b) => Array.isArray(b) && setBoards(b));
  const loadSpaces = () => fetch('/api/spaces').then((r) => r.json()).then((d) => d?.spaces && setSpaces(d));
  const curSpace = view.startsWith('space:') ? spaces.spaces.find((sp) => sp.id === view.slice(6)) : null;
  useEffect(() => {
    fetch('/api/auth/me').then((r) => r.json()).then((u) => u?.email && setMe(u));
    load();
    loadSpaces();
  }, []);
  useEffect(() => { try { localStorage.setItem('ld-home-layout', layout); } catch { /* sem storage */ } }, [layout]);
  useEffect(() => { history.replaceState(null, '', view === 'home' ? '/' : `#${view}`); setQ(''); }, [view]);
  useEffect(() => { if (location.hash === '#search') { history.replaceState(null, '', '/'); setTimeout(() => searchRef.current?.focus(), 50); } }, []);
  useEffect(() => {
    const close = (e) => { if (newRef.current && !newRef.current.contains(e.target)) setNewMenu(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);

  const create = async (template = '', name) => {
    if (busy) return;
    setBusy(true);
    const tpl = TEMPLATES.find((t) => t.id === template);
    try {
      const b = await apiSend('POST', '/api/boards', { name: name || (template ? tpl.name : 'Quadro sem título'), template });
      if (curSpace) await apiSend('POST', '/api/spaces/board', { board: b.id, space: curSpace.id });     // criado dentro do espaço aberto
      location.href = `/board/${b.id}`;
    } catch (err) { alert(err.message); setBusy(false); }
  };
  const importFile = async (file) => {
    if (!file) return;
    try {
      const d = JSON.parse(await file.text());
      const b = await apiSend('POST', '/api/boards', { name: file.name.replace(/\.json$/i, '') });
      await apiSend('PUT', `/api/boards/${b.id}/diagram`, { nodes: d.nodes || [], edges: d.edges || [], viewport: d.viewport || null });
      location.href = `/board/${b.id}`;
    } catch (err) { alert(`Não consegui importar: ${err.message}`); }
  };
  const action = async (id, b) => {
    if (id === 'open') location.href = `/board/${b.id}`;
    if (id === 'rename') {
      const n = prompt('Novo nome do quadro:', b.name);
      if (n?.trim()) { await apiSend('PATCH', `/api/boards/${b.id}`, { name: n.trim() }).catch((e) => alert(e.message)); load(); }
    }
    if (id === 'duplicate') { await apiSend('POST', `/api/boards/${b.id}/duplicate`).catch((e) => alert(e.message)); load(); }
    if (id === 'share') setShareFor(b);
    if (id === 'space') setPickFor(b);
    if (id === 'leave' && confirm(`Sair do quadro "${b.name}"? Ele some de Projetos compartilhados até ${b.owner} compartilhar de novo.`)) {
      await apiSend('POST', `/api/boards/${b.id}/leave`).catch((e) => alert(e.message)); load();
    }
    if (id === 'delete' && confirm(`Excluir o quadro "${b.name}"? Não dá para desfazer.`)) {
      await apiSend('DELETE', `/api/boards/${b.id}`).catch((e) => alert(e.message)); load();
    }
  };
  const toggleStar = async (b) => {
    setBoards((list) => list.map((x) => (x.id === b.id ? { ...x, starred: !b.starred } : x)));
    await apiSend('PATCH', `/api/boards/${b.id}`, { starred: !b.starred }).catch(() => load());
  };

  // Pastas: Meus projetos (sou o dono) · Projetos compartilhados (alguém compartilhou comigo)
  const inView = (b, v) => (v === 'mine' ? b.access === 'owner'
    : v === 'shared' ? b.access === 'edit' || b.access === 'view'
      : v === 'all' ? true
      : v.startsWith('space:') ? !!curSpace?.boards.includes(b.id)
        : v === 'starred' ? b.starred && b.access !== 'admin'
          : b.access !== 'admin');
  const count = (v) => (boards || []).filter((b) => inView(b, v)).length;
  const shown = useMemo(() => {
    const query = q.trim().toLowerCase();
    return (boards || []).filter((b) => inView(b, view) && (!query || b.name.toLowerCase().includes(query) || b.owner.toLowerCase().includes(query)));
  }, [boards, q, view, curSpace]);
  const TITLES = { starred: 'Favoritos', mine: 'Meus projetos', shared: 'Projetos compartilhados comigo', all: 'Todos os quadros (administrador)' };
  const EMPTY = { starred: 'Nenhum favorito ainda.', mine: 'Você ainda não criou quadros.', shared: 'Ninguém compartilhou um quadro com você ainda.', all: 'Nenhum quadro.' };
  const accessTag = (b) => (b.access === 'edit' || b.access === 'view'
    ? html`<span className=${'acc-tag ' + b.access}>${b.access === 'view' ? html`<${Eye} size=${11} />` : html`<${Pencil} size=${11} />`} ${ROLE_LABEL[b.access]}</span>`
    : b.access === 'admin' ? html`<span className="acc-tag admin"><${Shield} size=${11} /> Admin</span>`
      : b.shares?.length ? html`<span className="acc-tag shared" title=${b.shares.map((p) => `${p.name} – ${ROLE_LABEL[p.role]}`).join('\n')}>
          <${Users} size=${11} /> ${b.shares.length} pessoa(s)</span>` : null);
  const online = (b) => (b.online > 0 ? html`<span className="live-dot" title=${`${b.online} pessoa(s) com o quadro aberto agora`}></span>` : null);
  const firstName = (me?.name || '').split(' ')[0];

  return html`<div className=${'home' + (side ? '' : ' side-closed')}>
    ${!side && html`<div className="hs-mini">
      <button className="icon-round" title="Mostrar a barra lateral" onClick=${() => setSide(true)}><${Menu} size=${18} /></button>
      <a className="hs-brand" href="/"><span className="logo-mark"><${Activity} size=${15} color="white" strokeWidth=${2.6} /></span>Live Diagram</a>
    </div>`}
    <aside className="home-side">
      <div className="hs-top">
        <button className="icon-round hs-toggle" title="Esconder a barra lateral" onClick=${() => setSide(false)}><${PanelLeftClose} size=${18} /></button>
        <a className="hs-brand" href="/"><span className="logo-mark"><${Activity} size=${15} color="white" strokeWidth=${2.6} /></span>Live Diagram</a>
        <div className="new-wrap" ref=${newRef}>
          <button className="new-btn" title="Criar" onClick=${() => setNewMenu(!newMenu)}><${Plus} size=${20} /></button>
          ${newMenu && html`<div className="pop-menu new-menu">
            <button onClick=${() => create('')}><${Plus} size=${16} /> Quadro em branco</button>
            <button onClick=${() => { setNewMenu(false); setView('home'); document.querySelector('.start-card')?.scrollIntoView({ behavior: 'smooth' }); }}>
              <${LayoutTemplate} size=${16} /> Usar um modelo</button>
            <span className="menu-sep"></span>
            <button onClick=${() => { setNewMenu(false); fileRef.current.click(); }}><${FileUp} size=${16} /> Importar quadro (.json)</button>
          </div>`}
        </div>
      </div>
      <nav className="hs-nav">
        <button className=${view === 'home' ? 'on' : ''} onClick=${() => setView('home')}><${Home} size=${17} /> Início</button>
        <button className=${view === 'starred' ? 'on' : ''} onClick=${() => setView('starred')}><${Star} size=${17} /> Favoritos</button>
        <button onClick=${() => { setView('home'); searchRef.current?.focus(); }}><${Search} size=${17} /> Buscar</button>
      </nav>
      <div className="hs-sep"></div>
      <div className="hs-label">Pastas</div>
      <nav className="hs-nav">
        <button className=${view === 'mine' ? 'on' : ''} onClick=${() => setView('mine')}><${FolderOpen} size=${17} /> Meus projetos
          ${boards && html`<span className="hs-count">${count('mine')}</span>`}</button>
        <button className=${view === 'shared' ? 'on' : ''} onClick=${() => setView('shared')}><${Users} size=${17} /> Projetos compartilhados
          ${boards && html`<span className="hs-count">${count('shared')}</span>`}</button>
        ${me?.role === 'admin' && html`<button className=${view === 'all' ? 'on' : ''} onClick=${() => setView('all')}><${Shield} size=${17} /> Todos (admin)</button>`}
      </nav>
      <div className="hs-sep"></div>
      <${SpacesNav} data=${spaces} view=${view} setView=${setView} onChange=${setSpaces} />
      <div className="hs-bottom">
        ${me && html`<div className="hs-user">
          <${UserMenu} me=${me} onOpen=${setModal} />
          <div className="hs-user-info"><b>${me.name}</b><span>${me.role === 'admin' ? 'Administrador' : 'Membro'}</span></div>
        </div>`}
      </div>
    </aside>

    <main className="home-main">
      <div className="hm-top">
        ${me?.role === 'admin' && html`<button className="dark-btn" onClick=${() => setModal('users')}><${UserPlus} size=${16} /> Convidar pessoas</button>`}
      </div>
      <h1 className="hello">${greeting()}${firstName ? `, ${firstName}` : ''}</h1>
      <label className="big-search">
        <${Search} size=${18} />
        <input ref=${searchRef} placeholder="Buscar quadros pelo nome ou dono" value=${q} onInput=${(e) => setQ(e.target.value)} />
        ${q && html`<button className="icon-round" onClick=${() => setQ('')} title="Limpar"><${X} size=${16} /></button>`}
      </label>

      ${(view === 'home' || view === 'mine') && !q && html`<section className="start-card">
        <h2>Começar algo novo</h2>
        <div className="tpl-row">
          ${TEMPLATES.map((t) => html`<button key=${t.id || 'blank'} className="tpl" onClick=${() => create(t.id)} disabled=${busy}>
            <div className=${'tpl-thumb' + (t.id ? '' : ' blank')}><${TemplatePreview} id=${t.id} /></div>
            <span>${t.id ? t.name : html`<b>Criar quadro em branco</b>`}</span>
          </button>`)}
        </div>
      </section>`}

      <section className="recents">
        <div className="rc-head">
          <h2>${q ? `Resultados para "${q}"` : curSpace ? html`<span className="space-title"><span className="sp-ico big" style=${{ background: curSpace.color }}>${curSpace.name.trim()[0]?.toUpperCase()}</span>${curSpace.name}</span>`
            : TITLES[view] || 'Voltar aos recentes'}</h2>
          ${curSpace && html`<button className="dark-btn sm" onClick=${() => create('')} disabled=${busy}><${Plus} size=${15} /> Novo quadro neste espaço</button>`}
          <div className="seg-mini">
            <button className=${layout === 'grid' ? 'on' : ''} title="Grade" onClick=${() => setLayout('grid')}><${LayoutGrid} size=${16} /></button>
            <button className=${layout === 'list' ? 'on' : ''} title="Lista" onClick=${() => setLayout('list')}><${List} size=${16} /></button>
          </div>
        </div>
        ${boards === null ? html`<p className="muted-text">Carregando…</p>`
          : shown.length === 0 ? html`<div className="empty-state">
              ${q ? 'Nenhum quadro encontrado.' : curSpace ? 'Este espaço está vazio.' : EMPTY[view] || 'Você ainda não tem quadros.'}
              ${curSpace && !q && html`<p className="muted-text">Arraste um quadro para o espaço na barra lateral, use ⋯ → <b>Mover para espaço</b> ou crie um novo aqui.</p>`}
              ${view === 'shared' && !q && html`<p className="muted-text">Quando alguém usar <b>Compartilhar</b> em um quadro com o seu e-mail, ele aparece aqui.</p>`}
              ${!q && (view === 'home' || view === 'mine') && html`<button className="dark-btn" onClick=${() => create('')}><${Plus} size=${16} /> Criar o primeiro quadro</button>`}
            </div>`
          : layout === 'list' ? html`<div className="rc-table">
              <div className="rc-row rc-th"><span>Nome</span><span>Componentes</span><span>Última abertura</span><span>Dono</span><span></span></div>
              ${shown.map((b) => html`<div key=${b.id} className="rc-row" draggable="true" onDragStart=${(e) => e.dataTransfer.setData('text/ld-board', b.id)}
                  onClick=${() => { location.href = `/board/${b.id}`; }}>
                <span className="rc-name"><span className="b-icon" style=${{ background: b.color }}>${online(b)}</span>
                  <span><b>${b.name} ${accessTag(b)}</b><small>${b.updatedBy ? `Modificado por ${b.updatedBy}` : 'Sem alterações'} · ${when(b.updated)}</small></span></span>
                <span className="muted">${b.nodes}</span>
                <span className="muted">${when(b.opened)}</span>
                <span className="muted">${b.owner}</span>
                <span className="rc-actions">
                  <button className=${'icon-round star' + (b.starred ? ' on' : '')} title=${b.starred ? 'Remover dos favoritos' : 'Favoritar'}
                    onClick=${(e) => { e.stopPropagation(); toggleStar(b); }}><${Star} size=${17} fill=${b.starred ? 'currentColor' : 'none'} /></button>
                  <${BoardMenu} board=${b} onAction=${action} />
                </span>
              </div>`)}
            </div>`
          : html`<div className="rc-grid">
              ${shown.map((b) => html`<div key=${b.id} className="rc-card" draggable="true" onDragStart=${(e) => e.dataTransfer.setData('text/ld-board', b.id)}
                  onClick=${() => { location.href = `/board/${b.id}`; }}>
                <div className="rc-thumb" style=${{ '--c': b.color }}><span className="b-icon big" style=${{ background: b.color }}>${online(b)}</span>
                  ${accessTag(b) && html`<span className="rc-thumb-tag">${accessTag(b)}</span>`}</div>
                <div className="rc-card-foot">
                  <span><b>${b.name}</b><small>${b.owner} · ${when(b.opened || b.updated)}</small></span>
                  <button className=${'icon-round star' + (b.starred ? ' on' : '')} onClick=${(e) => { e.stopPropagation(); toggleStar(b); }}>
                    <${Star} size=${16} fill=${b.starred ? 'currentColor' : 'none'} /></button>
                  <${BoardMenu} board=${b} onAction=${action} />
                </div>
              </div>`)}
            </div>`}
      </section>
    </main>

    <input type="file" accept=".json" ref=${fileRef} style=${{ display: 'none' }} onChange=${(e) => { importFile(e.target.files[0]); e.target.value = ''; }} />
    ${modal === 'users' && me && html`<${UsersModal} me=${me} onClose=${() => setModal(null)} />`}
    ${modal === 'password' && html`<${PasswordModal} onClose=${() => setModal(null)} />`}
    ${shareFor && html`<${ShareModal} boardId=${shareFor.id} onClose=${() => setShareFor(null)} onChanged=${load} />`}
    ${pickFor && html`<${SpacePicker} board=${pickFor} data=${spaces} onClose=${() => setPickFor(null)}
      onPick=${(sid) => apiSend('POST', '/api/spaces/board', { board: pickFor.id, space: sid }).then((d) => { setSpaces(d); setPickFor(null); }).catch((e) => alert(e.message))} />`}
  </div>`;
}

createRoot(document.getElementById('root')).render(html`<${HomeApp} />`);
