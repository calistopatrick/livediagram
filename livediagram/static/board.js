// Elementos de quadro branco (estilo Miro): Frame, Sticky note, Texto, Formas,
// Desenho livre (caneta) e Imagem. Cada um é um tipo de nó do React Flow.
import React, { useState, useRef, useEffect } from 'react';
import { Handle, Position, NodeResizer, NodeToolbar, useReactFlow } from '@xyflow/react';
import {
  MousePointer2, Frame, StickyNote, Type, Shapes, Pencil, Image as ImageIcon,
  Trash2, Copy, Bold, AlignLeft, AlignCenter, AlignRight, MessageCircle, Undo2, Redo2, Wrench } from 'lucide-react';
import htm from 'htm';

const html = htm.bind(React.createElement);
const uid = (p) => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export const STICKY_COLORS = ['#fef08a', '#fed7aa', '#fbcfe8', '#e9d5ff', '#bfdbfe', '#a5f3fc', '#bbf7d0', '#e5e7eb', '#ffffff'];
export const INK_COLORS = ['#0f172a', '#475569', '#ef4444', '#f97316', '#eab308', '#22c55e', '#3b82f6', '#8b5cf6', '#ec4899'];
const FILL_COLORS = ['#ffffff', '#f1f5f9', '#fef9c3', '#ffedd5', '#fce7f3', '#ede9fe', '#dbeafe', '#dcfce7', 'transparent'];
const FRAME_COLORS = ['#ffffff', '#f1f5f9', '#fef3c7', '#ffedd5', '#fce7f3', '#ede9fe', '#dbeafe', '#dcfce7', '#e2e8f0', '#fee2e2'];
const FONT_SIZES = [10, 12, 14, 16, 20, 24, 32, 40, 56, 72];

// ---------------------------------------------------------------------------
// Formas (viewBox 0..100, esticadas para o tamanho do nó)
// ---------------------------------------------------------------------------
export const SHAPES = {
  rect: { name: 'Retângulo', el: (p) => html`<rect x="1" y="1" width="98" height="98" ...${p} />` },
  rounded: { name: 'Arredondado', el: (p) => html`<rect x="1" y="1" width="98" height="98" rx="12" ...${p} />` },
  ellipse: { name: 'Círculo / Elipse', el: (p) => html`<ellipse cx="50" cy="50" rx="49" ry="49" ...${p} />` },
  diamond: { name: 'Losango', el: (p) => html`<polygon points="50,1 99,50 50,99 1,50" ...${p} />` },
  triangle: { name: 'Triângulo', el: (p) => html`<polygon points="50,1 99,99 1,99" ...${p} />` },
  hexagon: { name: 'Hexágono', el: (p) => html`<polygon points="25,1 75,1 99,50 75,99 25,99 1,50" ...${p} />` },
  parallelogram: { name: 'Paralelogramo', el: (p) => html`<polygon points="22,1 99,1 78,99 1,99" ...${p} />` },
  arrow: { name: 'Seta', el: (p) => html`<polygon points="1,28 64,28 64,1 99,50 64,99 64,72 1,72" ...${p} />` },
  star: { name: 'Estrela', el: (p) => html`<polygon points="50,2 62,37 98,37 69,59 80,96 50,74 20,96 31,59 2,37 38,37" ...${p} />` },
  cylinder: {
    name: 'Cilindro (banco)',
    el: (p) => html`<g ...${p}><path d="M1 12 C1 -2 99 -2 99 12 V88 C99 102 1 102 1 88 Z" /><path d="M1 12 C1 26 99 26 99 12" fill="none" /></g>`,
  },
};

export const ShapeIcon = ({ shape, size = 22 }) => html`
  <svg width=${size} height=${size} viewBox="-4 -4 108 108" preserveAspectRatio="none">
    ${SHAPES[shape].el({ fill: 'none', stroke: 'currentColor', strokeWidth: 9, vectorEffect: 'none', strokeLinejoin: 'round' })}
  </svg>`;

// ---------------------------------------------------------------------------
// Peças comuns
// ---------------------------------------------------------------------------
const Handles = () => ['Top', 'Right', 'Bottom', 'Left'].map((side) => html`
  <${Handle} key=${side} id=${side.toLowerCase()} type="source" position=${Position[side]} className="handle" />`);

// Edição de texto no próprio quadro (duplo clique)
function useEditing(id, data) {
  const { updateNodeData } = useReactFlow();
  const [editing, setEditing] = useState(!!data.editNow);
  useEffect(() => { if (data.editNow) updateNodeData(id, { editNow: undefined }); }, []);
  return [editing, setEditing, (patch) => updateNodeData(id, patch)];
}

function EditArea({ value, onCommit, style, className }) {
  const ref = useRef(null);
  useEffect(() => { const el = ref.current; el.focus(); el.select(); }, []);
  return html`<textarea ref=${ref} className=${'edit-area nodrag nowheel nopan ' + (className || '')} style=${style}
    defaultValue=${value || ''} spellCheck="false"
    onBlur=${(e) => onCommit(e.target.value)}
    onKeyDown=${(e) => { e.stopPropagation(); if (e.key === 'Escape') e.currentTarget.blur(); }} />`;
}

const Swatches = ({ colors, value, onChange, title }) => html`
  <div className="tb-swatches" title=${title || ''}>
    ${colors.map((c) => html`<button key=${c} className=${'tb-swatch' + (value === c ? ' active' : '') + (c === 'transparent' ? ' none' : '')}
        style=${{ background: c === 'transparent' ? undefined : c }} title=${c === 'transparent' ? 'Sem preenchimento' : c}
        onClick=${() => onChange(c)}></button>`)}
  </div>`;

const FontSize = ({ value, onChange }) => html`
  <select className="tb-select" title="Tamanho da fonte" value=${value} onChange=${(e) => onChange(Number(e.target.value))}>
    ${FONT_SIZES.map((s) => html`<option key=${s} value=${s}>${s}</option>`)}
  </select>`;

const TbSep = () => html`<span className="tb-sep"></span>`;

// Barra flutuante acima do elemento selecionado (cores, fonte, duplicar, excluir)
function Toolbar({ id, visible, children }) {
  const { getNode, addNodes, deleteElements, setNodes } = useReactFlow();
  const duplicate = () => {
    const n = getNode(id);
    if (!n) return;
    const { measured, selected, dragging, ...rest } = n;
    setNodes((nds) => nds.map((x) => ({ ...x, selected: false })));
    addNodes({ ...rest, id: uid('b'), position: { x: n.position.x + 30, y: n.position.y + 30 }, selected: true, data: { ...n.data } });
  };
  return html`
    <${NodeToolbar} isVisible=${visible} position=${Position.Top} offset=${12}>
      <div className="node-toolbar nodrag nopan">
        ${children}
        ${children && html`<${TbSep} />`}
        <button className="tb-btn" title="Duplicar" onClick=${duplicate}><${Copy} size=${14} /></button>
        <button className="tb-btn danger" title="Excluir" onClick=${() => deleteElements({ nodes: [{ id }] })}><${Trash2} size=${14} /></button>
      </div>
    <//>`;
}

const TextView = ({ text, style, placeholder }) => html`
  <div className="board-text" style=${style}>${text || html`<span className="placeholder">${placeholder}</span>`}</div>`;

// ---------------------------------------------------------------------------
// Sticky note
// ---------------------------------------------------------------------------
function StickyNode({ id, data, selected }) {
  const [editing, setEditing, update] = useEditing(id, data);
  const color = data.color || STICKY_COLORS[0];
  const style = { fontSize: data.fontSize || 18, textAlign: data.align || 'center', fontWeight: data.bold ? 700 : 400 };
  return html`
    <div className=${'board-node sticky' + (selected ? ' selected' : '')} style=${{ background: color }} onDoubleClick=${() => setEditing(true)}>
      <${NodeResizer} isVisible=${selected && !editing} minWidth=${80} minHeight=${80} color="#4f46e5" />
      <${Toolbar} id=${id} visible=${selected && !editing}>
        <${Swatches} colors=${STICKY_COLORS} value=${color} onChange=${(c) => update({ color: c })} />
        <${TbSep} />
        <${FontSize} value=${style.fontSize} onChange=${(v) => update({ fontSize: v })} />
        <${TextStyleButtons} data=${data} update=${update} />
      <//>
      <${Handles} />
      ${editing
        ? html`<${EditArea} value=${data.text} style=${style} onCommit=${(t) => { update({ text: t }); setEditing(false); }} />`
        : html`<${TextView} text=${data.text} style=${style} placeholder="Duplo clique para escrever" />`}
    </div>`;
}

const TextStyleButtons = ({ data, update }) => html`
  <button className=${'tb-btn' + (data.bold ? ' active' : '')} title="Negrito" onClick=${() => update({ bold: !data.bold })}><${Bold} size=${14} /></button>
  ${[['left', AlignLeft], ['center', AlignCenter], ['right', AlignRight]].map(([a, Icon]) => html`
    <button key=${a} className=${'tb-btn' + ((data.align || 'center') === a ? ' active' : '')} title="Alinhamento" onClick=${() => update({ align: a })}><${Icon} size=${14} /></button>`)}`;

// ---------------------------------------------------------------------------
// Texto livre
// ---------------------------------------------------------------------------
function TextNode({ id, data, selected }) {
  const [editing, setEditing, update] = useEditing(id, data);
  const style = {
    fontSize: data.fontSize || 20, color: data.color || '#0f172a',
    textAlign: data.align || 'left', fontWeight: data.bold ? 700 : 400,
  };
  return html`
    <div className=${'board-node text-node' + (selected ? ' selected' : '')} onDoubleClick=${() => setEditing(true)}>
      <${NodeResizer} isVisible=${selected && !editing} minWidth=${40} minHeight=${24} color="#4f46e5" />
      <${Toolbar} id=${id} visible=${selected && !editing}>
        <${Swatches} colors=${INK_COLORS} value=${style.color} onChange=${(c) => update({ color: c })} />
        <${TbSep} />
        <${FontSize} value=${style.fontSize} onChange=${(v) => update({ fontSize: v })} />
        <${TextStyleButtons} data=${{ ...data, align: style.textAlign }} update=${update} />
      <//>
      <${Handles} />
      ${editing
        ? html`<${EditArea} value=${data.text} style=${style} onCommit=${(t) => { update({ text: t }); setEditing(false); }} />`
        : html`<${TextView} text=${data.text} style=${style} placeholder="Texto" />`}
    </div>`;
}

// ---------------------------------------------------------------------------
// Formas
// ---------------------------------------------------------------------------
function ShapeNode({ id, data, selected }) {
  const [editing, setEditing, update] = useEditing(id, data);
  const shape = SHAPES[data.shape] ? data.shape : 'rect';
  const fill = data.fill || '#ffffff';
  const stroke = data.stroke || '#334155';
  const style = { fontSize: data.fontSize || 16, color: data.textColor || '#0f172a', textAlign: data.align || 'center', fontWeight: data.bold ? 700 : 400 };
  return html`
    <div className=${'board-node shape-node' + (selected ? ' selected' : '')} onDoubleClick=${() => setEditing(true)}>
      <${NodeResizer} isVisible=${selected && !editing} minWidth=${30} minHeight=${30} color="#4f46e5" />
      <${Toolbar} id=${id} visible=${selected && !editing}>
        <select className="tb-select" title="Forma" value=${shape} onChange=${(e) => update({ shape: e.target.value })}>
          ${Object.entries(SHAPES).map(([k, s]) => html`<option key=${k} value=${k}>${s.name}</option>`)}
        </select>
        <${TbSep} />
        <span className="tb-label">Fundo</span><${Swatches} colors=${FILL_COLORS} value=${fill} onChange=${(c) => update({ fill: c })} />
        <${TbSep} />
        <span className="tb-label">Borda</span><${Swatches} colors=${INK_COLORS.slice(0, 7)} value=${stroke} onChange=${(c) => update({ stroke: c })} />
        <${TbSep} />
        <${FontSize} value=${style.fontSize} onChange=${(v) => update({ fontSize: v })} />
      <//>
      <${Handles} />
      <svg className="shape-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
        ${SHAPES[shape].el({ fill: fill === 'transparent' ? 'none' : fill, stroke, strokeWidth: data.strokeWidth || 2, vectorEffect: 'non-scaling-stroke', strokeLinejoin: 'round' })}
      </svg>
      <div className="shape-content">
        ${editing
          ? html`<${EditArea} value=${data.text} style=${style} onCommit=${(t) => { update({ text: t }); setEditing(false); }} />`
          : html`<${TextView} text=${data.text} style=${style} placeholder="" />`}
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Frame (área que agrupa elementos — ao mover, leva junto o que está dentro)
// ---------------------------------------------------------------------------
function FrameNode({ id, data, selected }) {
  const [editing, setEditing, update] = useEditing(id, data);
  const bg = data.color || '#ffffff';
  return html`
    <div className=${'board-node frame-node' + (selected ? ' selected' : '')} style=${{ background: bg }}>
      <${NodeResizer} isVisible=${selected} minWidth=${120} minHeight=${80} color="#4f46e5" />
      <${Toolbar} id=${id} visible=${selected && !editing}>
        <${Swatches} colors=${FRAME_COLORS} value=${bg} onChange=${(c) => update({ color: c })} />
      <//>
      <div className="frame-title" onDoubleClick=${(e) => { e.stopPropagation(); setEditing(true); }} title="Duplo clique para renomear">
        ${editing
          ? html`<input autoFocus className="nodrag frame-title-input" defaultValue=${data.title || ''}
              onBlur=${(e) => { update({ title: e.target.value }); setEditing(false); }}
              onKeyDown=${(e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur(); }} />`
          : (data.title || 'Frame')}
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Desenho livre (caneta)
// ---------------------------------------------------------------------------
export function pointsToPath(pts) {
  if (!pts.length) return '';
  if (pts.length < 3) {
    const [a, b = pts[0]] = pts;
    return `M${a[0]} ${a[1]} L${b[0] + 0.01} ${b[1] + 0.01}`;
  }
  let d = `M${pts[0][0]} ${pts[0][1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q${pts[i][0]} ${pts[i][1]} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  return d + ` L${last[0]} ${last[1]}`;
}

function DrawNode({ id, data, selected }) {
  const { updateNodeData } = useReactFlow();
  const update = (p) => updateNodeData(id, p);
  return html`
    <div className=${'board-node draw-node' + (selected ? ' selected' : '')}>
      <${NodeResizer} isVisible=${selected} minWidth=${10} minHeight=${10} color="#4f46e5" />
      <${Toolbar} id=${id} visible=${selected}>
        <${Swatches} colors=${INK_COLORS} value=${data.color} onChange=${(c) => update({ color: c })} />
        <${TbSep} />
        ${[2, 4, 8].map((w) => html`<button key=${w} className=${'tb-btn' + (data.width === w ? ' active' : '')} title=${w + 'px'} onClick=${() => update({ width: w })}>
          <span className="pen-dot" style=${{ width: w + 2, height: w + 2 }}></span></button>`)}
      <//>
      <svg width="100%" height="100%" viewBox=${`0 0 ${data.vw} ${data.vh}`} preserveAspectRatio="none" style=${{ overflow: 'visible' }}>
        <path d=${data.d} fill="none" stroke=${data.color || '#0f172a'} strokeWidth=${data.width || 3}
              strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </div>`;
}

// ---------------------------------------------------------------------------
// Imagem
// ---------------------------------------------------------------------------
function ImageNode({ id, data, selected }) {
  return html`
    <div className=${'board-node image-node' + (selected ? ' selected' : '')}>
      <${NodeResizer} isVisible=${selected} keepAspectRatio=${true} minWidth=${30} minHeight=${30} color="#4f46e5" />
      <${Toolbar} id=${id} visible=${selected} />
      <${Handles} />
      <img src=${data.src} alt=${data.name || ''} draggable="false" />
    </div>`;
}

export const boardNodeTypes = {
  sticky: StickyNode, text: TextNode, shape: ShapeNode, frame: FrameNode, draw: DrawNode, image: ImageNode,
};
export const BOARD_TYPES = Object.keys(boardNodeTypes);

// Cria um elemento centralizado na posição clicada
export function createBoardNode(tool, pos, opts = {}) {
  const make = (type, w, h, data, extra = {}) => ({
    id: uid('b'), type, position: { x: Math.round(pos.x - w / 2), y: Math.round(pos.y - h / 2) },
    width: w, height: h, data, ...extra,
  });
  if (tool === 'sticky') return make('sticky', 200, 200, { color: opts.stickyColor || STICKY_COLORS[0], text: '', editNow: true });
  if (tool === 'text') return make('text', 220, 44, { text: '', fontSize: 20, editNow: true });
  if (tool === 'frame') return make('frame', 640, 420, { title: 'Frame' }, { zIndex: -1 });
  if (tool.startsWith('shape')) return make('shape', 160, 110, { shape: tool.split(':')[1] || 'rect', text: '', editNow: false });
  return null;
}

// Cor da miniatura (minimap)
export function boardMiniColor(n) {
  if (n.type === 'sticky') return n.data.color || STICKY_COLORS[0];
  if (n.type === 'frame') return '#e2e8f0';
  if (n.type === 'shape') return n.data.fill && n.data.fill !== 'transparent' ? n.data.fill : '#cbd5e1';
  if (n.type === 'draw') return n.data.color || '#0f172a';
  return '#cbd5e1';
}

// ---------------------------------------------------------------------------
// Barra de ferramentas vertical (lado esquerdo do canvas)
// ---------------------------------------------------------------------------
export function BoardTools({ tool, setTool, pen, setPen, onImage, onUndo, onRedo, canUndo, canRedo, toolsOpen, onTools }) {
  const [menu, setMenu] = useState(null); // 'shape' | 'pen' | null
  const isShape = tool.startsWith('shape');
  const Btn = ({ id, icon, title, onClick, active }) => html`
    <button className=${'bt-btn' + (active ?? tool === id ? ' active' : '')} title=${title}
            onClick=${onClick || (() => { setTool(id); setMenu(null); })}>${icon}</button>`;
 return html`<div className="bt-column nodrag nopan">
    <div className="board-tools">
      <${Btn} id="select" title="Selecionar (V)" icon=${html`<${MousePointer2} size=${18} />`} />
      <span className="bt-sep"></span>
      <${Btn} id="frame" title="Frame (F)" icon=${html`<${Frame} size=${18} />`} />
      <${Btn} id="sticky" title="Sticky note (N)" icon=${html`<${StickyNote} size=${18} />`} />
      <${Btn} id="text" title="Texto (T)" icon=${html`<${Type} size=${18} />`} />
      <div className="bt-wrap">
        <${Btn} id="shape" title="Formas (S)" active=${isShape} icon=${html`<${Shapes} size=${18} />`}
          onClick=${() => { setMenu(menu === 'shape' ? null : 'shape'); if (!isShape) setTool('shape:rect'); }} />
        ${menu === 'shape' && html`<div className="bt-pop shapes-pop">
          ${Object.entries(SHAPES).map(([k, s]) => html`<button key=${k} title=${s.name}
              className=${'bt-btn' + (tool === 'shape:' + k ? ' active' : '')}
              onClick=${() => { setTool('shape:' + k); setMenu(null); }}><${ShapeIcon} shape=${k} /></button>`)}
        </div>`}
      </div>
      <${Btn} id="tools" title="Ferramentas — infraestrutura, APIs, webhook, dados, linguagens, agendador…"
        icon=${html`<${Wrench} size=${18} />`} active=${!!toolsOpen} onClick=${() => { setMenu(null); onTools(); }} />
      <div className="bt-wrap">
        <${Btn} id="pen" title="Caneta (P)" icon=${html`<${Pencil} size=${18} />`}
          onClick=${() => { setTool('pen'); setMenu(menu === 'pen' ? null : 'pen'); }} />
        ${menu === 'pen' && html`<div className="bt-pop pen-pop">
          <div className="tb-swatches wrap">
            ${INK_COLORS.map((c) => html`<button key=${c} className=${'tb-swatch' + (pen.color === c ? ' active' : '')} style=${{ background: c }}
                onClick=${() => setPen({ ...pen, color: c })}></button>`)}
          </div>
          <div className="pen-widths">
            ${[2, 4, 8, 14].map((w) => html`<button key=${w} className=${'tb-btn' + (pen.width === w ? ' active' : '')} onClick=${() => setPen({ ...pen, width: w })}>
              <span className="pen-dot" style=${{ width: w + 2, height: w + 2, background: pen.color }}></span></button>`)}
          </div>
        </div>`}
      </div>
      <${Btn} id="image" title="Imagem (I) — também aceita colar (Ctrl+V) ou arrastar arquivo" icon=${html`<${ImageIcon} size=${18} />`}
        onClick=${() => { setMenu(null); onImage(); }} active=${false} />
      <span className="bt-sep"></span>
      <${Btn} id="comment" title="Comentário (C) — clique na tela onde quer comentar" icon=${html`<${MessageCircle} size=${18} />`} />
    </div>
    <div className="board-tools">
      <button className="bt-btn" title="Desfazer (Ctrl+Z)" disabled=${!canUndo} onClick=${onUndo}><${Undo2} size=${18} /></button>
      <button className="bt-btn" title="Refazer (Ctrl+Y ou Ctrl+Shift+Z)" disabled=${!canRedo} onClick=${onRedo}><${Redo2} size=${18} /></button>
    </div>
  </div>`;
}

// ---------------------------------------------------------------------------
// Camada de desenho (ativa com a caneta)
// ---------------------------------------------------------------------------
export function PenOverlay({ pen, screenToFlowPosition, onStroke }) {
  const [live, setLive] = useState(null); // pontos na tela (para pré-visualização)
  const ref = useRef(null);
  const flowPts = useRef([]);

  const down = (e) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const box = ref.current.getBoundingClientRect();
    flowPts.current = [screenToFlowPosition({ x: e.clientX, y: e.clientY })];
    setLive([[e.clientX - box.left, e.clientY - box.top]]);
  };
  const move = (e) => {
    if (!live) return;
    const box = ref.current.getBoundingClientRect();
    const p = [e.clientX - box.left, e.clientY - box.top];
    const last = live[live.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 2) return;
    flowPts.current.push(screenToFlowPosition({ x: e.clientX, y: e.clientY }));
    setLive((l) => [...l, p]);
  };
  const up = () => {
    if (!live) return;
    const pts = flowPts.current;
    setLive(null);
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const pad = pen.width;
    const minX = Math.min(...xs) - pad, minY = Math.min(...ys) - pad;
    const w = Math.max(Math.max(...xs) - minX + pad, 4), h = Math.max(Math.max(...ys) - minY + pad, 4);
    const local = pts.map((p) => [+(p.x - minX).toFixed(1), +(p.y - minY).toFixed(1)]);
    onStroke({
      id: uid('b'), type: 'draw', position: { x: minX, y: minY }, width: w, height: h,
      data: { d: pointsToPath(local), vw: w, vh: h, color: pen.color, width: pen.width },
    });
  };

  return html`
    <div ref=${ref} className="pen-overlay" onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up}>
      ${live && html`<svg className="pen-live"><path d=${pointsToPath(live)} fill="none" stroke=${pen.color}
          strokeWidth=${pen.width} strokeLinecap="round" strokeLinejoin="round" /></svg>`}
    </div>`;
}
