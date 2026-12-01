// Conta do usuário: menu (avatar), alterar senha e gerenciar usuários.
// Usado pela tela inicial (home.js) e pelo quadro (app.js).
import React, { useState, useEffect, useRef } from 'react';
import { X, Plus, Trash2, Users, Lock, LogOut, ChevronDown } from 'lucide-react';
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
  const [f, setF] = useState({ name: '', email: '', password: '', admin: false });
  const [msg, setMsg] = useState(null);
  const load = () => fetch('/api/auth/users').then((r) => r.json()).then((u) => Array.isArray(u) && setUsers(u));
  useEffect(() => { load(); }, []);
  const add = async (e) => {
    e.preventDefault();
    try { await apiSend('POST', '/api/auth/users', f); setMsg({ ok: `Conta de ${f.name} criada. Passe o e-mail e a senha para a pessoa.` }); setF({ name: '', email: '', password: '', admin: false }); load(); }
    catch (err) { setMsg({ err: err.message }); }
  };
  const remove = async (u) => {
    if (!confirm(`Excluir a conta de ${u.name} (${u.email})?`)) return;
    try { await apiSend('DELETE', `/api/auth/users/${encodeURIComponent(u.email)}`); load(); } catch (err) { setMsg({ err: err.message }); }
  };
  return html`<${Modal} title="Usuários" onClose=${onClose}>
    <div className="user-list">
      ${users.map((u) => html`<div key=${u.email} className="user-row">
        <span className="ct-avatar" style=${{ background: avatarColor(u.name) }}>${initials(u.name)}</span>
        <div className="user-info"><b>${u.name}${u.email === me.email ? ' (você)' : ''}</b><span>${u.email}</span></div>
        <span className=${'role ' + u.role}>${u.role === 'admin' ? 'admin' : 'usuário'}</span>
        ${u.email !== me.email && html`<button className="icon-btn" title="Excluir conta" onClick=${() => remove(u)}><${Trash2} size=${14} /></button>`}
      </div>`)}
    </div>
    <form className="modal-form" onSubmit=${add}>
      <div className="section-title">Nova conta</div>
      <label>Nome<input value=${f.name} onChange=${(e) => setF({ ...f, name: e.target.value })} /></label>
      <label>E-mail<input type="email" value=${f.email} onChange=${(e) => setF({ ...f, email: e.target.value })} /></label>
      <label>Senha inicial<input type="text" value=${f.password} onChange=${(e) => setF({ ...f, password: e.target.value })} placeholder="mínimo 6 caracteres" /></label>
      <label className="switch"><input type="checkbox" checked=${f.admin} onChange=${(e) => setF({ ...f, admin: e.target.checked })} /><span>Administrador (pode criar e excluir contas)</span></label>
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

