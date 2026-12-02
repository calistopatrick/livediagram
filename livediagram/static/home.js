// Tela inicial (depois do login), no estilo do "Home" do Miro:
// barra lateral, saudação, busca, "Começar algo novo" e a lista de quadros recentes.
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Plus, Home, Star, Search, Activity, LayoutGrid, List, MoreHorizontal, Pencil, Copy, Trash2, ExternalLink,
  FileUp, LayoutTemplate, UserPlus, X, FolderOpen, Users, Share2, LogOut, Eye, Shield,
} from 'lucide-react';
import htm from 'htm';
import { avatarColor, initials, apiSend, PasswordModal, UsersModal, UserMenu, ShareModal, ROLE_LABEL } from './account.js';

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
      <span className="menu-sep"></span>
      ${shared ? item('leave', html`<${LogOut} size=${15} />`, 'Sair do quadro', true)
        : item('delete', html`<${Trash2} size=${15} />`, 'Excluir', true)}
    </div>`}
  </div>`;
}

function HomeApp() {
  const [me, setMe] = useState(null);
  const [boards, setBoards] = useState(null);
  const [view, setView] = useState(() => (['mine', 'shared', 'starred', 'all'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'home'));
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
  useEffect(() => {
    fetch('/api/auth/me').then((r) => r.json()).then((u) => u?.email && setMe(u));
    load();
  }, []);
  useEffect(() => { try { localStorage.setItem('ld-home-layout', layout); } catch { /* sem storage */ } }, [layout]);
  useEffect(() => { history.replaceState(null, '', view === 'home' ? '/' : `#${view}`); }, [view]);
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
        : v === 'starred' ? b.starred && b.access !== 'admin'
          : b.access !== 'admin');
  const count = (v) => (boards || []).filter((b) => inView(b, v)).length;
  const shown = useMemo(() => {
    const query = q.trim().toLowerCase();
    return (boards || []).filter((b) => inView(b, view) && (!query || b.name.toLowerCase().includes(query) || b.owner.toLowerCase().includes(query)));
  }, [boards, q, view]);
  const TITLES = { starred: 'Favoritos', mine: 'Meus projetos', shared: 'Projetos compartilhados comigo', all: 'Todos os quadros (administrador)' };
  const EMPTY = { starred: 'Nenhum favorito ainda.', mine: 'Você ainda não criou quadros.', shared: 'Ninguém compartilhou um quadro com você ainda.', all: 'Nenhum quadro.' };
  const accessTag = (b) => (b.access === 'edit' || b.access === 'view'
    ? html`<span className=${'acc-tag ' + b.access}>${b.access === 'view' ? html`<${Eye} size=${11} />` : html`<${Pencil} size=${11} />`} ${ROLE_LABEL[b.access]}</span>`
    : b.access === 'admin' ? html`<span className="acc-tag admin"><${Shield} size=${11} /> Admin</span>`
      : b.shares?.length ? html`<span className="acc-tag shared" title=${b.shares.map((p) => `${p.name} – ${ROLE_LABEL[p.role]}`).join('\n')}>
          <${Users} size=${11} /> ${b.shares.length} pessoa(s)</span>` : null);
  const online = (b) => (b.online > 0 ? html`<span className="live-dot" title=${`${b.online} pessoa(s) com o quadro aberto agora`}></span>` : null);
  const firstName = (me?.name || '').split(' ')[0];

  return html`<div className="home">
    <aside className="home-side">
      <div className="hs-top">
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
      <div className="hs-label">Favoritos</div>
      <div className="hs-stars">
        ${(boards || []).filter((b) => b.starred).map((b) => html`<a key=${b.id} href=${`/board/${b.id}`} className="hs-star">
          <span className="b-icon small" style=${{ background: b.color }}></span><span>${b.name}</span></a>`)}
        ${boards && !boards.some((b) => b.starred) && html`<p className="hs-hint">Marque um quadro com <${Star} size=${11} /> para ele aparecer aqui.</p>`}
      </div>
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
          <h2>${q ? `Resultados para "${q}"` : TITLES[view] || 'Voltar aos recentes'}</h2>
          <div className="seg-mini">
            <button className=${layout === 'grid' ? 'on' : ''} title="Grade" onClick=${() => setLayout('grid')}><${LayoutGrid} size=${16} /></button>
            <button className=${layout === 'list' ? 'on' : ''} title="Lista" onClick=${() => setLayout('list')}><${List} size=${16} /></button>
          </div>
        </div>
        ${boards === null ? html`<p className="muted-text">Carregando…</p>`
          : shown.length === 0 ? html`<div className="empty-state">
              ${q ? 'Nenhum quadro encontrado.' : EMPTY[view] || 'Você ainda não tem quadros.'}
              ${view === 'shared' && !q && html`<p className="muted-text">Quando alguém usar <b>Compartilhar</b> em um quadro com o seu e-mail, ele aparece aqui.</p>`}
              ${!q && (view === 'home' || view === 'mine') && html`<button className="dark-btn" onClick=${() => create('')}><${Plus} size=${16} /> Criar o primeiro quadro</button>`}
            </div>`
          : layout === 'list' ? html`<div className="rc-table">
              <div className="rc-row rc-th"><span>Nome</span><span>Componentes</span><span>Última abertura</span><span>Dono</span><span></span></div>
              ${shown.map((b) => html`<div key=${b.id} className="rc-row" onClick=${() => { location.href = `/board/${b.id}`; }}>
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
              ${shown.map((b) => html`<div key=${b.id} className="rc-card" onClick=${() => { location.href = `/board/${b.id}`; }}>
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
  </div>`;
}

createRoot(document.getElementById('root')).render(html`<${HomeApp} />`);
