// Conta do usuário: menu (avatar), alterar senha e gerenciar usuários.
// Usado pela tela inicial (home.js) e pelo quadro (app.js).
import React, { useState, useEffect, useRef } from 'react';
import { X, Plus, Trash2, Users, Lock, LogOut, ChevronDown, Link2, Eye, Pencil, Crown, Check, KeyRound } from 'lucide-react';
import htm from 'htm';

const html = htm.bind(React.createElement);

export const initials = (name) => (name || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
export const avatarColor = (name) => {
  const colors = ['#6366f1', '#0ea5e9', '#14b8a6', '#f97316', '#ec4899', '#8b5cf6', '#22c55e', '#eab308'];
  let h = 0; for (const c of name || '') h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return colors[h % colors.length];
};

// ============================================================================
// Conta: menu do usuário, trocar senha, gerenciar usuários (administrador)
// ============================================================================
export function Modal({ title, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return html`<div className="modal-backdrop" onPointerDown=${(e) => e.target === e.currentTarget && onClose()}>
    <div className="modal" role="dialog" aria-label=${title}>
      <header><b>${title}</b><button className="icon-btn" onClick=${onClose} title="Fechar"><${X} size=${16} /></button></header>
      <div className="modal-body">${children}</div>
    </div>
  </div>`;
}

export const apiSend = async (method, url, body) => {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Erro ${r.status}`);
  return data;
};

export function PasswordModal({ onClose }) {
  const [f, setF] = useState({ current: '', password: '', confirm: '' });
  const [msg, setMsg] = useState(null);
  const save = async (e) => {
    e.preventDefault();
    if (f.password !== f.confirm) return setMsg({ err: 'As senhas não conferem.' });
    try { await apiSend('POST', '/api/auth/password', f); setMsg({ ok: 'Senha alterada.' }); setF({ current: '', password: '', confirm: '' }); }
    catch (err) { setMsg({ err: err.message }); }
  };
  return html`<${Modal} title="Alterar senha" onClose=${onClose}>
    <form className="modal-form" onSubmit=${save}>
      <label>Senha atual<input type="password" value=${f.current} onChange=${(e) => setF({ ...f, current: e.target.value })} autoFocus /></label>
      <label>Nova senha<input type="password" value=${f.password} onChange=${(e) => setF({ ...f, password: e.target.value })} /></label>
      <label>Confirmar nova senha<input type="password" value=${f.confirm} onChange=${(e) => setF({ ...f, confirm: e.target.value })} /></label>
      ${msg?.err && html`<div className="hint error">${msg.err}</div>`}
      ${msg?.ok && html`<div className="hint ok">${msg.ok}</div>`}
      <button className="btn primary" type="submit">Salvar</button>
    </form>
  <//>`;
}

export function UsersModal({ me, onClose }) {
  const [users, setUsers] = useState([]);
  const [lic, setLic] = useState(null);
  const [f, setF] = useState({ name: '', email: '', password: '', admin: false, licensed: true });
  const [msg, setMsg] = useState(null);
  const [editTotal, setEditTotal] = useState(null);
  const load = () => {
    fetch('/api/auth/users').then((r) => r.json()).then((u) => Array.isArray(u) && setUsers(u));
    fetch('/api/auth/licenses').then((r) => r.json()).then((l) => l?.total != null && setLic(l));
  };
  useEffect(() => { load(); }, []);
  const full = lic && lic.available <= 0;
  const add = async (e) => {
    e.preventDefault();
    try {
      await apiSend('POST', '/api/auth/users', { ...f, licensed: f.licensed && !full });
      setMsg({ ok: f.licensed && !full ? `Conta de ${f.name} criada (1 licença usada). Passe o e-mail e a senha para a pessoa.`
        : `Conta de ${f.name} criada SEM licença: ela só consegue entrar depois que você der uma licença.` });
      setF({ name: '', email: '', password: '', admin: false, licensed: true }); load();
    } catch (err) { setMsg({ err: err.message }); }
  };
  const remove = async (u) => {
    if (!confirm(`Excluir a conta de ${u.name} (${u.email})?${u.licensed ? ' A licença dela fica disponível.' : ''}`)) return;
    try { await apiSend('DELETE', `/api/auth/users/${encodeURIComponent(u.email)}`); load(); } catch (err) { setMsg({ err: err.message }); }
  };
  const toggleLicense = async (u) => {
    if (u.licensed && !confirm(`Tirar a licença de ${u.name}? A pessoa é desconectada e não consegue entrar até receber uma licença de novo.`)) return;
    try { setLic(await apiSend('POST', `/api/auth/users/${encodeURIComponent(u.email)}/license`, { licensed: !u.licensed })); setMsg(null); load(); }
    catch (err) { setMsg({ err: err.message }); }
  };
  const saveTotal = async (e) => {
    e.preventDefault();
    try { setLic(await apiSend('PUT', '/api/auth/licenses', { total: Number(editTotal) })); setEditTotal(null); setMsg(null); }
    catch (err) { setMsg({ err: err.message }); }
  };
  const pct = lic ? Math.min(100, (lic.used / Math.max(1, lic.total)) * 100) : 0;
  return html`<${Modal} title="Usuários" onClose=${onClose}>
    ${lic && html`<div className=${'lic-box' + (full ? ' full' : '')}>
      <div className="lic-top">
        <span className="lic-num"><b>${lic.used}/${lic.total}</b> licenças em uso</span>
        <span className="lic-free">${lic.available} disponível(is)</span>
        ${editTotal === null && html`<button type="button" className="link-btn" onClick=${() => setEditTotal(String(lic.total))}>Alterar total</button>`}
      </div>
      <div className="lic-bar"><span style=${{ width: `${pct}%` }}></span></div>
      ${editTotal !== null && html`<form className="lic-edit" onSubmit=${saveTotal}>
        <label>Total de licenças<input type="number" min=${lic.used} value=${editTotal} onChange=${(e) => setEditTotal(e.target.value)} autoFocus /></label>
        <button className="btn primary" type="submit">Salvar</button>
        <button className="btn" type="button" onClick=${() => setEditTotal(null)}>Cancelar</button>
      </form>`}
      <div className="lic-hint">Cada usuário com licença usa 1. Sem licença a pessoa não consegue entrar.</div>
    </div>`}
    <div className="user-list">
      ${users.map((u) => html`<div key=${u.email} className=${'user-row' + (u.licensed ? '' : ' no-lic')}>
        <span className="ct-avatar" style=${{ background: avatarColor(u.name) }}>${initials(u.name)}</span>
        <div className="user-info"><b>${u.name}${u.email === me.email ? ' (você)' : ''}</b><span>${u.email}</span></div>
        <span className=${'role ' + u.role}>${u.role === 'admin' ? 'admin' : 'usuário'}</span>
        <button type="button" className=${'lic-pill' + (u.licensed ? ' on' : '')} disabled=${u.email === me.email}
          title=${u.email === me.email ? 'Você não pode tirar a sua própria licença' : u.licensed ? 'Clique para tirar a licença' : full ? 'Sem licenças disponíveis' : 'Clique para dar uma licença'}
          onClick=${() => toggleLicense(u)}>${u.licensed ? html`<span className="lb-in"><${KeyRound} size=${12} /> Com licença</span>` : html`<span className="lb-in"><${KeyRound} size=${12} /> Sem licença</span>`}</button>
        ${u.email !== me.email && html`<button className="icon-btn" title="Excluir conta" onClick=${() => remove(u)}><${Trash2} size=${14} /></button>`}
      </div>`)}
    </div>
    <form className="modal-form" onSubmit=${add}>
      <div className="section-title">Nova conta</div>
      <label>Nome<input value=${f.name} onChange=${(e) => setF({ ...f, name: e.target.value })} /></label>
      <label>E-mail<input type="email" value=${f.email} onChange=${(e) => setF({ ...f, email: e.target.value })} /></label>
      <label>Senha inicial<input type="text" value=${f.password} onChange=${(e) => setF({ ...f, password: e.target.value })} placeholder="mínimo 6 caracteres" /></label>
      <label className="switch"><input type="checkbox" checked=${f.admin} onChange=${(e) => setF({ ...f, admin: e.target.checked })} /><span>Administrador (pode criar e excluir contas)</span></label>
      <label className="switch"><input type="checkbox" checked=${f.licensed && !full} disabled=${full} onChange=${(e) => setF({ ...f, licensed: e.target.checked })} />
        <span>${full ? `Sem licenças disponíveis (${lic.used}/${lic.total}) — a conta será criada sem licença` : 'Usar 1 licença (a pessoa já consegue entrar)'}</span></label>
      ${msg?.err && html`<div className="hint error">${msg.err}</div>`}
      ${msg?.ok && html`<div className="hint ok">${msg.ok}</div>`}
      <button className="btn primary" type="submit"><${Plus} size=${14} /> Criar conta</button>
    </form>
  <//>`;
}

export function UserMenu({ me, onOpen }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);
  const logout = async () => { await fetch('/api/auth/logout', { method: 'POST' }); location.href = '/login'; };
  return html`<div className="user-menu" ref=${ref}>
    <button className="user-btn" onClick=${() => setOpen(!open)} title=${`${me.name} · ${me.email}`}>
      <span className="ct-avatar" style=${{ background: avatarColor(me.name) }}>${initials(me.name)}</span><${ChevronDown} size=${13} />
    </button>
    ${open && html`<div className="user-drop">
      <div className="user-head"><b>${me.name}</b><span>${me.email}</span></div>
      ${me.role === 'admin' && html`<button onClick=${() => { setOpen(false); onOpen('users'); }}><${Users} size=${15} /> Usuários</button>`}
      <button onClick=${() => { setOpen(false); onOpen('password'); }}><${Lock} size=${15} /> Alterar senha</button>
      <button onClick=${logout} className="danger"><${LogOut} size=${15} /> Sair</button>
    </div>`}
  </div>`;
}


// ============================================================================
// Compartilhar quadro (como no Miro): convidar pessoas com "Pode editar" ou "Pode visualizar"
// ============================================================================
export const ROLE_LABEL = { owner: 'Dono', edit: 'Pode editar', view: 'Pode visualizar', admin: 'Administrador' };

export function ShareModal({ boardId, onClose, onChanged }) {
  const [info, setInfo] = useState(null);
  const [dir, setDir] = useState([]);
  const [who, setWho] = useState('');
  const [role, setRole] = useState('edit');
  const [msg, setMsg] = useState(null);
  const [copied, setCopied] = useState(false);
  const url = `/api/boards/${encodeURIComponent(boardId)}/shares`;
  const load = () => fetch(url).then((r) => r.json()).then((d) => (d.error ? setMsg({ err: d.error }) : setInfo(d)));
  useEffect(() => {
    load();
    fetch('/api/users/directory').then((r) => r.json()).then((u) => Array.isArray(u) && setDir(u));
  }, []);
  const taken = new Set([info?.owner?.email, ...(info?.shares || []).map((p) => p.email)]);
  const options = dir.filter((u) => !taken.has(u.email));
  const resolve = (text) => {
    const t = text.trim().toLowerCase();
    return options.find((u) => u.email.toLowerCase() === t || u.name.toLowerCase() === t || `${u.name} <${u.email}>`.toLowerCase() === t);
  };
  const send = async (email, r) => {
    try { setInfo(await apiSend('POST', url, { email, role: r })); setMsg(null); onChanged?.(); }
    catch (err) { setMsg({ err: err.message }); }
  };
  const invite = async (e) => {
    e.preventDefault();
    const u = resolve(who);
    if (!u) { setMsg({ err: who.includes('@') ? 'Não existe conta com esse e-mail. Um administrador cria a conta no menu Usuários.' : 'Escolha uma pessoa da lista.' }); return; }
    await send(u.email, role);
    setWho('');
    setMsg({ ok: `${u.name} agora ${role === 'edit' ? 'pode editar' : 'pode visualizar'} este quadro.` });
  };
  const copyLink = () => {
    navigator.clipboard?.writeText(`${location.origin}/board/${boardId}`);
    setCopied(true); setTimeout(() => setCopied(false), 1500);
  };
  const manage = info?.canManage;
  const person = (p, right) => html`<div key=${p.email} className="share-row">
    <span className="ct-avatar" style=${{ background: avatarColor(p.name) }}>${initials(p.name)}
      ${p.online && html`<i className="online-dot" title="Com o quadro aberto agora"></i>`}</span>
    <div className="user-info"><b>${p.name}</b><span>${p.email}</span></div>
    ${right}
  </div>`;

  return html`<${Modal} title=${`Compartilhar${info?.board ? ` "${info.board}"` : ''}`} onClose=${onClose}>
    ${manage && html`<form className="share-invite" onSubmit=${invite}>
      <input list="ld-share-dir" placeholder="Nome ou e-mail de quem vai participar" value=${who} autoFocus
        onChange=${(e) => { setWho(e.target.value); setMsg(null); }} />
      <datalist id="ld-share-dir">${options.map((u) => html`<option key=${u.email} value=${u.email}>${u.name}</option>`)}</datalist>
      <select value=${role} onChange=${(e) => setRole(e.target.value)}>
        <option value="edit">Pode editar</option><option value="view">Pode visualizar</option>
      </select>
      <button className="btn primary" type="submit" disabled=${!who.trim()}>Convidar</button>
    </form>`}
    ${msg?.err && html`<div className="hint error">${msg.err}</div>`}
    ${msg?.ok && html`<div className="hint ok">${msg.ok}</div>`}
    <div className="section-title">Acesso ao quadro</div>
    ${!info ? html`<div className="hint">Carregando…</div>` : html`<div className="share-list">
      ${person(info.owner, html`<span className="role-tag owner"><${Crown} size=${12} /> Dono</span>`)}
      ${info.shares.map((p) => person(p, manage
        ? html`<select className="role-select" value=${p.role} onChange=${(e) => send(p.email, e.target.value === 'remove' ? '' : e.target.value)}>
            <option value="edit">Pode editar</option><option value="view">Pode visualizar</option>
            <option value="remove">Remover acesso</option></select>`
        : html`<span className="role-tag">${p.role === 'edit' ? html`<${Pencil} size=${12} />` : html`<${Eye} size=${12} />`} ${ROLE_LABEL[p.role]}</span>`))}
      ${!info.shares.length && html`<div className="hint">Ainda não compartilhado. Só ${info.owner.name} vê este quadro.</div>`}
    </div>`}
    <div className="share-legend">
      <span><${Pencil} size=${12} /> <b>Pode editar</b>: mexe no quadro junto com você, ao mesmo tempo, executa o fluxo e compartilha.</span>
      <span><${Eye} size=${12} /> <b>Pode visualizar</b>: vê o quadro e o status ao vivo, sem alterar nem executar.</span>
    </div>
    <div className="share-foot">
      <button type="button" className="link-btn strong" onClick=${copyLink}>${copied ? html`<span className="lb-in"><${Check} size=${14} /> Link copiado</span>` : html`<span className="lb-in"><${Link2} size=${14} /> Copiar link do quadro</span>`}</button>
      <span className="hint">O link só abre para quem tem acesso.</span>
    </div>
  <//>`;
}

// Avatares de quem está com o quadro aberto agora
export function PresenceStack({ users, me, max = 4 }) {
  const others = (users || []).filter((u) => u.cid !== me);
  if (!others.length) return null;
  const shown = others.slice(0, max);
  return html`<div className="presence" title=${others.map((u) => `${u.name}${u.access === 'view' ? ' (visualizando)' : ''}`).join('\n')}>
    ${shown.map((u) => html`<span key=${u.cid} className="ct-avatar presence-av" style=${{ background: avatarColor(u.name), '--c': avatarColor(u.name) }}>${initials(u.name)}</span>`)}
    ${others.length > max && html`<span className="ct-avatar presence-av more">+${others.length - max}</span>`}
  </div>`;
}
