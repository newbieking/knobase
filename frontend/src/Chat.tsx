import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { Plus, MessageSquare, Sparkles, ArrowUp, BookOpen, ChevronDown, ChevronRight, FileText, Copy, Check, ThumbsUp, ShieldCheck, Paperclip, Loader2, PanelLeftClose, PanelLeftOpen, Trash2, CircleHelp, Workflow, Search, ArrowUpRight, X } from 'lucide-react';
import type { Bootstrap, ChatResponse, Citation, Document, Message, RetrievalTrace } from './types';
import { apiStream } from './api';
import { Badge } from './ui';

function linkifyCitations(content: string, citations?: Citation[]): string {
  if (!citations?.length) return content;
  const ids = new Set(citations.map(c => c.id));
  return content
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, idx) =>
      idx % 2 === 1
        ? part
        : part.replace(/\[(\d+)\](?!\()/g, (match, id: string) =>
            ids.has(id) ? `[${id}](#cite-${id})` : match,
          ),
    )
    .join('');
}

function rerankSummary(trace: RetrievalTrace): string {
  if (trace.rerankStatus === 'gateway') return `重排成功 (${trace.rerankMs}ms)`;
  if (trace.rerankStatus === 'fallback') return `重排降级${trace.rerankDetail ? ` (${trace.rerankDetail})` : ''}`;
  if (trace.rerankStatus === 'disabled') return '未启用重排';
  return '本地重排';
}

function semanticLabel(trace: RetrievalTrace): string {
  if (!trace.hybridSearch || trace.semanticRoute === 'disabled') return '关键词召回';
  return trace.semanticRoute === 'gateway' ? '混合召回 (gateway)' : '混合召回 (LSI)';
}

function formatUsage(usage?: Record<string, number> | null): string | null {
  if (!usage) return null;
  const total = usage.total_tokens ?? usage.totalTokens;
  const input = usage.input_tokens ?? usage.prompt_tokens;
  const output = usage.output_tokens ?? usage.completion_tokens;
  if (typeof total === 'number') {
    if (typeof input === 'number' && typeof output === 'number') return `Token ${total} (${input}/${output})`;
    return `Token ${total}`;
  }
  return null;
}

function ExecutionChain({
  trace,
  open,
  debugMode,
  onToggle,
  selectedId,
  onSelect,
}: {
  trace: RetrievalTrace;
  open: boolean;
  debugMode: boolean;
  onToggle: () => void;
  selectedId?: string;
  onSelect: (c: Citation) => void;
}) {
  const isOpen = debugMode || open;
  const usageLabel = formatUsage(trace.usage);
  const bm25 = trace.bm25Top ?? [];
  const tfidf = trace.tfidfTop ?? [];
  const dense = trace.denseTop ?? [];
  const shifts = trace.rerankShifts ?? [];
  const tokens = trace.queryTokens ?? [];
  return (
    <div className={`trace-panel ${debugMode ? 'debug' : ''}`}>
      <button type="button" className="trace-toggle" aria-expanded={isOpen} onClick={onToggle}>
        {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Workflow size={13} />
        <strong>{debugMode ? '调试执行链' : '执行链'}</strong>
        <span>
          {semanticLabel(trace)} · {rerankSummary(trace)} · 候选 {trace.candidateCount} 条（引用 {trace.citedCount} 条）
        </span>
      </button>
      {isOpen && (
        <div className="trace-body">
          {debugMode && (
            <>
              <div className={`trace-step ${trace.rewriteStatus === 'rewritten' || trace.rewriteStatus === 'fallback' ? '' : 'unimplemented'}`}>
                <span className={`trace-dot ${trace.rewriteStatus === 'fallback' ? 'warn' : trace.rewriteStatus === 'rewritten' ? '' : 'idle'}`} />
                <div>
                  <strong>
                    1. Query 改写（Query Rewrite）
                    <em>
                      {trace.rewriteStatus === 'rewritten'
                        ? `已改写 · ${trace.rewriteMs ?? 0}ms`
                        : trace.rewriteStatus === 'fallback'
                          ? `回退原问题${trace.rewriteDetail ? ` · ${trace.rewriteDetail}` : ''}`
                          : trace.rewriteStatus === 'skipped_offline'
                            ? '离线跳过'
                            : '首轮跳过'}
                    </em>
                  </strong>
                  <p>
                    {trace.rewriteStatus === 'rewritten' && trace.rewrittenQuery
                      ? `检索词：${trace.rewrittenQuery}（仅用于检索，生成仍使用原问题）`
                      : trace.rewriteStatus === 'fallback'
                        ? '改写调用失败，已自动回退使用原问题检索'
                        : trace.rewriteStatus === 'skipped_offline'
                          ? '未配置模型网关，直接使用原问题检索'
                          : '无多轮历史上下文，首轮直接使用原问题检索（零额外延迟）'}
                  </p>
                </div>
              </div>
              <div className="trace-step unimplemented">
                <span className="trace-dot idle" />
                <div>
                  <strong>2. Multi-Query 扩展<em>未启用</em></strong>
                  <p>预留节点：同义改写并行召回与 RRF 融合</p>
                </div>
              </div>
            </>
          )}
          <div className="trace-step">
            <span className="trace-dot" />
            <div>
              <strong>{debugMode ? '3. 范围与分词归一化' : '范围与切分'}</strong>
              <p>
                {trace.documentCount} 份文档 / {trace.chunkCount} 个切片
                {debugMode && tokens.length > 0 && (
                  <span className="trace-tokens">
                    {tokens.map(t => <code key={t}>{t}</code>)}
                  </span>
                )}
              </p>
            </div>
          </div>
          <div className="trace-step">
            <span className={`trace-dot ${trace.semanticRoute === 'lsi' && trace.hybridSearch ? 'warn' : ''}`} />
            <div className="trace-step-wide">
              <strong>{debugMode ? `4. ${semanticLabel(trace)} + RRF` : semanticLabel(trace)}</strong>
              <p>耗时 {trace.retrievalMs}ms</p>
              {debugMode && (bm25.length > 0 || tfidf.length > 0 || dense.length > 0) && (
                <div className="trace-channels">
                  <div>
                    <span>BM25 ({bm25.length})</span>
                    {bm25.length ? bm25.map((h, i) => <small key={`b-${i}`}>#{i + 1} {h.name} p.{h.page} · {h.score.toFixed(2)}</small>) : <small>无命中</small>}
                  </div>
                  <div>
                    <span>TF-IDF ({tfidf.length})</span>
                    {tfidf.length ? tfidf.map((h, i) => <small key={`t-${i}`}>#{i + 1} {h.name} p.{h.page} · {h.score.toFixed(2)}</small>) : <small>无命中</small>}
                  </div>
                  <div>
                    <span>语义路 {trace.semanticRoute} ({dense.length})</span>
                    {dense.length ? dense.map((h, i) => <small key={`d-${i}`}>#{i + 1} {h.name} p.{h.page} · {h.score.toFixed(2)}</small>) : <small>无命中</small>}
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="trace-step">
            <span className={`trace-dot ${trace.rerankStatus === 'fallback' ? 'warn' : ''}`} />
            <div className="trace-step-wide">
              <strong>{debugMode ? `5. 级联重排 · ${rerankSummary(trace)}` : rerankSummary(trace)}</strong>
              <p>
                {trace.rerankStatus === 'gateway'
                  ? `模型重排已生效 · 生成耗时 ${trace.llmMs}ms`
                  : trace.rerankStatus === 'fallback'
                    ? `已回退本地重排 · 生成耗时 ${trace.llmMs}ms`
                    : `生成耗时 ${trace.llmMs}ms`}
              </p>
              {debugMode && shifts.length > 0 && (
                <div className="trace-shifts">
                  {shifts.map((s, i) => {
                    const delta = s.localRank - s.finalRank;
                    return (
                      <small key={`s-${i}`}>
                        <b>#{s.finalRank}</b> {s.name} p.{s.page} · local #{s.localRank} ({s.localScore.toFixed(2)}) → rerank #{s.finalRank} ({s.finalScore.toFixed(2)})
                        {delta !== 0 && <em className={delta > 0 ? 'up' : 'down'}>{delta > 0 ? ` ↑${delta}` : ` ↓${Math.abs(delta)}`}</em>}
                      </small>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
          {debugMode && (
            <>
              <div className="trace-step">
                <span className="trace-dot" />
                <div>
                  <strong>6. 上下文去重与预算裁剪</strong>
                  <p>保留 {trace.candidateCount} 条 · 重叠去重淘汰 {trace.dedupDropped ?? 0} 条 · 预算淘汰 {trace.budgetDropped ?? 0} 条</p>
                </div>
              </div>
              <div className="trace-step">
                <span className={`trace-dot ${trace.outcome === 'refusal' ? 'warn' : ''}`} />
                <div>
                  <strong>7. 生成与拒答判定</strong>
                  <p>
                    结果：{trace.outcome === 'refusal' ? `拒答 (${trace.refusalReason || 'unknown'})` : '正常回答'} · 耗时 {trace.llmMs}ms
                    {usageLabel ? ` · ${usageLabel}` : ''}
                  </p>
                </div>
              </div>
            </>
          )}
          {trace.candidates.length > 0 && (
            <div className="trace-candidates">
              <div className="trace-candidates-title">
                {debugMode ? `8. 引用过滤（候选 ${trace.candidateCount} → 正文引用 ${trace.citedCount}）` : `候选来源池（Top-${trace.candidateCount}）`}
              </div>
              <div className="trace-candidate-list">
                {trace.candidates.map((cand, idx) => (
                  <button
                    type="button"
                    key={`${cand.id}-${idx}`}
                    className={`trace-candidate ${cand.cited ? 'cited' : 'uncited'} ${selectedId === cand.id ? 'selected' : ''}`}
                    onClick={() => onSelect(cand)}
                  >
                    <span className="trace-cand-id">{cand.id}</span>
                    <FileText size={12} />
                    <strong>{cand.name}</strong>
                    <span className="trace-cand-meta">第 {cand.page || 1} 页 · {Math.round(cand.score * 100)}%</span>
                    <span className={`trace-cand-flag ${cand.cited ? 'cited' : ''}`}>
                      {cand.cited ? '已引用' : '未引用'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function Chat({ data, refresh, notify, onUpload, onPreview, initialQuestion, initialKbId, onQuestionUsed, onDeleteSession }: { data: Bootstrap; refresh: () => Promise<void>; notify: (message: string, error?: boolean) => void; onUpload: () => void; onPreview: (doc: Document) => void; initialQuestion: string; initialKbId: string; onQuestionUsed: () => void; onDeleteSession: (id: string) => void }) {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState(initialQuestion);
  const [kbId, setKbId] = useState(initialKbId || 'all');
  const [pending, setPending] = useState(false);
  const [showHistory, setShowHistory] = useState(true);
  const [citation, setCitation] = useState<Citation | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({});
  const [debugMode, setDebugMode] = useState<boolean>(() => { try { return localStorage.getItem('knobase-debug-trace') === '1'; } catch { return false; } });
  const [liked, setLiked] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem('knobase-feedback') || '[]'); } catch { return []; } });
  function toggleDebug() { const next = !debugMode; setDebugMode(next); try { localStorage.setItem('knobase-debug-trace', next ? '1' : '0'); } catch { /* ignore */ } }
  const bottom = useRef<HTMLDivElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (initialQuestion) { setInput(initialQuestion); onQuestionUsed(); textarea.current?.focus(); } }, [initialQuestion, onQuestionUsed]);
  useEffect(() => { if (initialKbId) { setKbId(initialKbId); setSessionId(null); setMessages([]); setCitation(null); textarea.current?.focus(); } }, [initialKbId]);
  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [messages, pending]);
  useEffect(() => { if (sessionId && !pending && !data.sessions.some(s => s.id === sessionId)) { setSessionId(null); setMessages([]); } }, [data.sessions, sessionId, pending]);
  async function send(question = input) {
    if (!question.trim() || pending) return;
    if (!data.documents.some(d => d.status === 'ready' && (kbId === 'all' || d.kbId === kbId))) { notify('当前范围还没有可检索的文档，请先导入知识。', true); return; }
    const trimmed = question.trim();
    const user: Message = { id: crypto.randomUUID(), role: 'user', content: trimmed };
    const draftId = `draft-${crypto.randomUUID()}`;
    let completed = false;
    setMessages(old => [...old, user]); setInput(''); setPending(true); setCitation(null);
    try {
      await apiStream(
        '/chat/stream',
        { question: trimmed, ...(kbId !== 'all' ? { kbId } : {}), ...(sessionId ? { sessionId } : {}) },
        (event, payload) => {
          if (event === 'meta') {
            const meta = payload as { model?: string; citations?: Citation[] };
            setMessages(old => old.some(m => m.id === draftId)
              ? old
              : [...old, { id: draftId, role: 'assistant', content: '', model: meta.model, citations: meta.citations }]);
          } else if (event === 'delta') {
            const delta = payload as { text?: string };
            const piece = delta.text || '';
            if (!piece) return;
            setMessages(old => old.some(m => m.id === draftId)
              ? old.map(m => m.id === draftId ? { ...m, content: m.content + piece } : m)
              : [...old, { id: draftId, role: 'assistant', content: piece }]);
          } else if (event === 'done') {
            const result = payload as ChatResponse;
            completed = true;
            setSessionId(result.sessionId);
            setMessages(old => old.some(m => m.id === draftId)
              ? old.map(m => m.id === draftId ? result.message : m)
              : [...old, result.message]);
          } else if (event === 'error') {
            const err = payload as { message?: string };
            throw new Error(err.message || '流式问答失败，请稍后重试');
          }
        },
      );
      if (!completed) throw new Error('流式响应意外中断，请重试');
      await refresh();
    } catch (e) {
      notify((e as Error).message, true);
      setMessages(old => old.filter(m => m.id !== user.id && m.id !== draftId));
      setInput(question);
    } finally {
      setPending(false); textarea.current?.focus();
    }
  }
  const prompts = [
    { icon: Sparkles, label: '探索产品知识', text: '产品 v2.4 版本有哪些更新？', color: 'orange' },
    { icon: Workflow, label: '梳理技术方案', text: 'RAG 系统的整体架构是怎样的？', color: 'blue' },
    { icon: BookOpen, label: '查找企业制度', text: '公司的年假政策是什么？', color: 'purple' },
    { icon: MessageSquare, label: '获取服务指引', text: '客户如何申请退款？', color: 'green' },
  ];
  async function copy(m: Message) { try { await navigator.clipboard.writeText(m.content); setCopied(m.id); setTimeout(() => setCopied(null), 2000); } catch { notify('复制失败，请手动选择并复制文本。', true); } }
  function like(id: string) { const next = liked.includes(id) ? liked.filter(v => v !== id) : [...liked, id]; setLiked(next); localStorage.setItem('knobase-feedback', JSON.stringify(next)); }
  return <div className={`chat-layout ${showHistory ? '' : 'history-hidden'} ${citation ? 'has-citation' : ''}`}><aside className="chat-history"><div className="chat-history-head"><span>对话记录</span><button className="icon-button" aria-label="收起历史记录" onClick={() => setShowHistory(false)}><PanelLeftClose size={17} /></button></div><button className="button new-chat" disabled={pending} onClick={() => { setSessionId(null); setMessages([]); setCitation(null); setInput(''); textarea.current?.focus(); }}><Plus size={16} />开启新对话</button><div className="history-label">最近的对话</div><div className="history-list">{data.sessions.length ? data.sessions.map(s => <div className={`history-item ${s.id === sessionId ? 'active' : ''}`} key={s.id}><button disabled={pending} onClick={() => { setSessionId(s.id); setMessages(s.messages); setCitation(null); }}><MessageSquare size={15} /><span>{s.title}</span></button><button className="history-delete" disabled={pending} aria-label={`删除对话 ${s.title}`} onClick={() => onDeleteSession(s.id)}><Trash2 size={13} /></button></div>) : <p className="no-history">新的灵感，从第一次提问开始。</p>}</div><div className="history-bottom"><ShieldCheck size={16} /><span>你的对话保存在本地工作区</span></div></aside><div className="chat-main"><div className="chat-topbar"><div>{!showHistory && <button className="icon-button" aria-label="展开历史记录" onClick={() => setShowHistory(true)}><PanelLeftOpen size={18} /></button>}<span className="chat-title"><Sparkles size={18} />知识问答</span><Badge tone={data.mode === 'connected' ? 'green' : 'amber'}>{data.mode === 'connected' ? '模型已连接' : '本地检索'}</Badge></div><div className="chat-topbar-actions"><button type="button" className={`debug-toggle ${debugMode ? 'active' : ''}`} aria-pressed={debugMode} onClick={toggleDebug}><Workflow size={14} /><span>调试模式</span></button><button className="icon-button" aria-label="问答模式说明" onClick={() => notify(data.mode === 'connected' ? '答案由已配置的模型基于检索证据生成，请核对原文引用。' : '当前使用本地 BM25 + TF-IDF 混合检索，答案摘录自真实文档；接入模型 API 后可启用生成式回答。')}><CircleHelp size={18} /></button></div></div><div className="chat-scroll">{messages.length === 0 ? <div className="chat-welcome"><div className="assistant-symbol"><Sparkles size={32} strokeWidth={1.5} /><span /><span /></div><span className="eyebrow">LESS SEARCHING. MORE KNOWING.</span><h1>你好，有什么想了解的？</h1><p>每一个好问题，都值得一个有据可依的答案。<br />从你的团队知识出发，发现更多可能。</p><div className="prompt-grid">{prompts.map(p => <button key={p.label} onClick={() => { setInput(p.text); textarea.current?.focus(); }}><span className={`prompt-icon ${p.color}`}><p.icon size={18} /></span><strong>{p.label}</strong><p>{p.text}</p><ArrowUpRight size={15} /></button>)}</div></div> : <div className="messages">{messages.map(m => <div className={`message message-${m.role}`} key={m.id}><div className="message-avatar">{m.role === 'assistant' ? <Sparkles size={19} /> : 'A'}</div><div className="message-body"><div className="message-byline"><strong>{m.role === 'assistant' ? '知序 AI' : '你'}</strong>{m.role === 'assistant' && <span>{m.model || '知识检索'}{m.elapsed !== undefined ? ` · ${(m.elapsed / 1000).toFixed(2)}s` : ''}</span>}</div>{m.role === 'assistant' && m.trace && <ExecutionChain trace={m.trace} open={!!expandedTraces[m.id]} debugMode={debugMode} onToggle={() => setExpandedTraces(old => ({ ...old, [m.id]: !old[m.id] }))} selectedId={citation?.id} onSelect={c => setCitation(citation?.id === c.id ? null : c)} />}<div className="markdown-content"><ReactMarkdown components={{ a({ href, children, ...props }) { if (href?.startsWith('#cite-')) { const id = href.slice(6); const target = m.citations?.find(c => c.id === id); if (target) return <button type="button" className={`inline-citation ${citation?.id === target.id ? 'selected' : ''}`} title={`查看来源：${target.name}`} onClick={() => setCitation(citation?.id === target.id ? null : target)}>{children}</button>; } return <a href={href} target="_blank" rel="noreferrer" {...props}>{children}</a>; } }}>{m.role === 'assistant' ? linkifyCitations(m.content, m.citations) : m.content}</ReactMarkdown></div>{m.citations && m.citations.length > 0 && <div className="citations"><div className="citations-title"><BookOpen size={13} />参考了 {m.citations.length} 个知识来源</div><div className="citation-list">{m.citations.map((c, i) => <button className={citation?.id === c.id ? 'selected' : ''} onClick={() => setCitation(citation?.id === c.id ? null : c)} key={`${c.id}-${i}`}><span>{/^\d+$/.test(c.id) ? c.id : i + 1}</span><FileText size={13} /><strong>{c.name}</strong><ChevronRight size={12} /></button>)}</div></div>}{m.role === 'assistant' && <div className="message-actions"><button aria-label="复制回答" title="复制回答" onClick={() => copy(m)}>{copied === m.id ? <Check size={14} /> : <Copy size={14} />}</button><button className={liked.includes(m.id) ? 'liked' : ''} aria-label="回答有帮助" aria-pressed={liked.includes(m.id)} title="回答有帮助" onClick={() => like(m.id)}><ThumbsUp size={14} /></button><span>{m.citations && m.citations.length > 0 ? '回答基于知识库内容，请核对引用来源' : '当前回答未附带可核验引用来源'}</span></div>}</div></div>)}{pending && !messages.some(m => m.id.startsWith('draft-') && m.content) && <div className="message message-assistant"><div className="message-avatar"><Sparkles size={19} /></div><div className="message-body"><div className="message-byline"><strong>知序 AI</strong><span>正在连接知识</span></div><div className="thinking"><Loader2 size={16} className="spin" /><span>正在检索相关文档并整理答案</span><i /><i /><i /></div></div></div>}<div ref={bottom} /></div>}</div><div className="composer-wrap"><div className={`composer ${pending ? 'busy' : ''}`}><div className="composer-scope"><BookOpen size={14} /><select aria-label="问答知识库范围" value={kbId} disabled={pending} onChange={e => setKbId(e.target.value)}><option value="all">全部知识库</option>{data.knowledgeBases.map(k => <option key={k.id} value={k.id}>{k.name}</option>)}</select><ChevronDown size={12} /><span className="composer-scope-divider" /><span><Search size={12} />{data.settings.hybridSearch ? '混合检索' : '关键词检索'}</span></div><textarea ref={textarea} value={input} maxLength={4000} placeholder="向你的知识库提问，让答案有迹可循…" aria-label="输入你的问题" rows={2} onChange={e => setInput(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }} /><div className="composer-bottom"><button className="icon-button" aria-label="上传知识文档" title="上传知识文档" onClick={onUpload}><Paperclip size={18} /></button><span>{input.length > 3500 ? `${input.length} / 4000` : 'Shift + Enter 换行'}</span><button className="send-button" disabled={!input.trim() || pending} aria-label="发送问题" onClick={() => void send()}>{pending ? <Loader2 size={18} className="spin" /> : <ArrowUp size={19} />}</button></div></div><div className="composer-disclaimer"><ShieldCheck size={12} />{data.mode === 'connected' ? 'AI 回答可能存在偏差，重要信息请核对来源。' : '本地检索模式 · 基于原文提取答案，不进行模型生成'}</div></div></div>{citation && <aside className="citation-panel"><div className="citation-panel-head"><h3>引用溯源</h3><button className="icon-button" aria-label="关闭引用" onClick={() => setCitation(null)}><X size={17} /></button></div><div className="citation-doc"><FileText size={23} /><h3>{citation.name}</h3><span>第 {citation.page || 1} 页 · 匹配度 {Math.round(citation.score * 100)}%</span></div><div className="citation-excerpt">{citation.excerpt}</div><button className="button" onClick={() => { const doc = data.documents.find(d => d.id === citation.documentId); if (doc) onPreview(doc); else notify('此文档已被移除。', true); }}>查看完整文档<ArrowUpRight size={14} /></button></aside>}</div>;
}
