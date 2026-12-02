// Barra lateral dentro do quadro (como no Miro): abre pelo ☰ do cartão do topo e fecha pelo ícone ▯.
// Mostra os atalhos da tela inicial, as pastas e os espaços com os quadros de cada um.
import React, { useState, useEffect } from 'react';
import {
  Home, Star, Search, FolderOpen, Users, Plus, ChevronRight, ChevronDown, PanelLeftClose, Activity, LayoutGrid,
} from 'lucide-react';
import htm from 'htm';
import { apiSend } from './account.js';

const html = htm.bind(React.createElement);

export function BoardSidebar({ boardId, onClose }) {
  const [boards, setBoards] = useState([]);
  const [spaces, setSpaces] = useState({ spaces: [], groups: [] });
  const [open, setOpen] = useState(() => { try { return JSON.parse(localStorage.getItem('ld-side-spaces') || '{}'); } catch { return {}; } });
  useEffect(() => {
    fetch('/api/boards').then((r) => r.json()).then((b) => Array.isArray(b) && setBoards(b));
    fetch('/api/spaces').then((r) => r.json()).then((d) => d?.spaces && setSpaces(d));
  }, []);
  useEffect(() => { try { localStorage.setItem('ld-side-spaces', JSON.stringify(open)); } catch { /* sem storage */ } }, [open]);
  // o espaço do quadro atual começa aberto
  useEffect(() => {
    const cur = spaces.spaces.find((sp) => sp.boards.includes(boardId));
    if (cur && open[cur.id] === undefined) setOpen((o) => ({ ...o, [cur.id]: true }));
  }, [spaces]);
  const byId = Object.fromEntries(boards.map((b) => [b.id, b]));
  const newBoard = async () => {
    try { const b = await apiSend('POST', '/api/boards', { name: 'Quadro sem título' }); location.href = `/board/${b.id}`; }
    catch (e) { alert(e.message); }
  };
  const count = (fn) => boards.filter(fn).length;
  const link = (href, icon, label, n) => html`<a className="bs-link" href=${href}>${icon}<span>${label}</span>${n != null && html`<span className="bs-count">${n}</span>`}</a>`;
  const space = (sp) => html`<div key=${sp.id} className="bs-space">
    <div className=${'bs-space-head' + (sp.boards.includes(boardId) ? ' cur' : '')} onClick=${() => setOpen((o) => ({ ...o, [sp.id]: !o[sp.id] }))}>
      ${open[sp.id] ? html`<${ChevronDown} size=${14} />` : html`<${ChevronRight} size=${14} />`}
      <span className="sp-ico" style=${{ background: sp.color }}>${(sp.name || '?').trim()[0]?.toUpperCase()}</span>
      <span className="bs-name">${sp.name}</span>
      <a className="bs-open" href=${`/#space:${sp.id}`} title="Abrir o espaço" onClick=${(e) => e.stopPropagation()}><${LayoutGrid} size=${13} /></a>
    </div>
    ${open[sp.id] && html`<div className="bs-boards">
      ${sp.boards.map((id) => byId[id]).filter(Boolean).map((b) => html`<a key=${b.id} className=${'bs-board' + (b.id === boardId ? ' on' : '')} href=${`/board/${b.id}`}>
        <span className="b-dot" style=${{ background: b.color }}></span><span className="bs-name">${b.name}</span></a>`)}
      ${!sp.boards.length && html`<span className="bs-empty">Nenhum quadro</span>`}
    </div>`}
  </div>`;
  const loose = spaces.spaces.filter((sp) => !sp.group);

  return html`<aside className="board-side">
    <div className="bs-top">
      <button className="bs-icon" title="Esconder a barra lateral" onClick=${onClose}><${PanelLeftClose} size=${18} /></button>
      <a className="bs-brand" href="/"><span className="logo-mark"><${Activity} size=${15} color="white" strokeWidth=${2.6} /></span>Live Diagram</a>
      <button className="bs-new" title="Novo quadro" onClick=${newBoard}><${Plus} size=${18} /></button>
    </div>
    <nav className="bs-nav">
      ${link('/', html`<${Home} size=${17} />`, 'Início')}
      ${link('/#starred', html`<${Star} size=${17} />`, 'Favoritos')}
      ${link('/#search', html`<${Search} size=${17} />`, 'Buscar')}
    </nav>
    <div className="bs-sep"></div>
    <div className="bs-label">Pastas</div>
    <nav className="bs-nav">
      ${link('/#mine', html`<${FolderOpen} size=${17} />`, 'Meus projetos', count((b) => b.access === 'owner'))}
      ${link('/#shared', html`<${Users} size=${17} />`, 'Projetos compartilhados', count((b) => b.access === 'edit' || b.access === 'view'))}
    </nav>
    <div className="bs-sep"></div>
    <div className="bs-label">Espaços</div>
    <div className="bs-spaces">
      ${!spaces.spaces.length && html`<p className="bs-hint">Crie espaços na tela inicial (Espaços → +) para organizar os quadros.</p>`}
      ${spaces.groups.map((g) => html`<div key=${g.id} className="bs-group">
        <div className="bs-group-name">${g.name}</div>
        ${spaces.spaces.filter((sp) => sp.group === g.id).map(space)}
      </div>`)}
      ${loose.map(space)}
    </div>
  </aside>`;
}
