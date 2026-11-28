// Shared across pages: graph rendering (with pan/zoom + open-in-new-tab),
// escaping helpers, and the full Markdown report generator.

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

function sanitizeId(name) {
  return String(name).replace(/[^a-zA-Z0-9_]/g, '_');
}

// confidenceMap (optional): { moduleName: confidence } - colors nodes
// red/amber/green by REAL confidence scores already computed elsewhere.
// allGreen (optional): forces every node green - used only for the
// explicitly-labeled "illustrative target state" diagram, never for a
// diagram presented as current/real data.
function buildMermaidSource(dependencyGraph, confidenceMap, allGreen) {
  const lines = ["%%{init: {'flowchart': {'nodeSpacing': 45, 'rankSpacing': 70, 'curve': 'basis'}}}%%", 'graph LR'];
  const declared = new Set();
  const colorOf = (mod) => {
    if (allGreen) return '#1F8B4C';
    if (!confidenceMap || !(mod in confidenceMap)) return null;
    const c = confidenceMap[mod];
    return c < 45 ? '#C0392B' : c < 70 ? '#C77800' : '#1F8B4C';
  };
  const declare = (mod) => {
    if (declared.has(mod)) return;
    lines.push(`    ${sanitizeId(mod)}["${mod}"]`);
    declared.add(mod);
  };
  for (const [mod, deps] of Object.entries(dependencyGraph)) {
    declare(mod); // every scanned file shows up as a node, even with zero connections
    (deps || []).forEach(d => {
      declare(d);
      lines.push(`    ${sanitizeId(mod)} --> ${sanitizeId(d)}`);
    });
  }
  if (confidenceMap || allGreen) {
    declared.forEach(mod => {
      const color = colorOf(mod);
      if (color) lines.push(`    style ${sanitizeId(mod)} fill:${color},color:#fff,stroke:#00000033`);
    });
  }
  return lines.join('\n');
}

// Real repos often have too many cross-cutting files to show all at once
// readably. Keep the most-connected nodes (the ones that actually explain
// the shape of the system) plus anything already in the risk pool, drop
// the rest, and say so honestly rather than rendering an unreadable web.
function computeGraphSubset(dependencyGraph, riskyModuleNames, maxNodes) {
  maxNodes = maxNodes || 12;
  const degree = {};
  for (const [mod, deps] of Object.entries(dependencyGraph)) {
    degree[mod] = (degree[mod] || 0) + deps.length;
    deps.forEach(d => { degree[d] = (degree[d] || 0) + 1; });
  }
  const allNodes = Object.keys(degree);
  if (allNodes.length <= maxNodes) {
    return { graph: dependencyGraph, kept: allNodes.length, total: allNodes.length };
  }

  const priority = new Set(riskyModuleNames || []);
  const ranked = allNodes.sort((a, b) => {
    const aPri = priority.has(a) ? 1 : 0, bPri = priority.has(b) ? 1 : 0;
    if (aPri !== bPri) return bPri - aPri;
    return (degree[b] || 0) - (degree[a] || 0);
  });
  const keep = new Set(ranked.slice(0, maxNodes));

  const filtered = {};
  for (const [mod, deps] of Object.entries(dependencyGraph)) {
    if (!keep.has(mod)) continue;
    filtered[mod] = deps.filter(d => keep.has(d));
  }
  return { graph: filtered, kept: keep.size, total: allNodes.length };
}

// Renders a graph into a bounded, pannable/zoomable frame (manual CSS
// transform pan/zoom - not relying on svg-pan-zoom's fit/viewBox
// assumptions against Mermaid's generated SVGs, which proved unreliable)
// and wires up drag-to-pan, scroll-to-zoom, and the toolbar buttons.
async function renderZoomableGraph(frameEl, mermaidSrc, title) {
  const containerId = 'g' + Math.random().toString(36).slice(2, 9);
  frameEl.innerHTML = `<div class="mermaid" id="${containerId}" style="display:inline-block; transform-origin:0 0;">${mermaidSrc}</div>`;

  try {
    await mermaid.run({ querySelector: `#${containerId}` });
  } catch (e) {
    frameEl.innerHTML = '<div style="padding:20px; color:var(--muted); font-size:13px;">Graph failed to render.</div>';
    return;
  }

  frameEl.__inner = document.getElementById(containerId);
  frameEl.__zoom = 1;
  frameEl.__panX = 20;
  frameEl.__panY = 20;
  frameEl.__mermaidSrc = mermaidSrc;
  frameEl.__title = title || 'Dependency Graph';
  _applyGraphTransform(frameEl);
  _wireGraphDragAndWheel(frameEl);
}

function _applyGraphTransform(frameEl) {
  const inner = frameEl.__inner;
  if (!inner) return;
  inner.style.transform = `translate(${frameEl.__panX}px, ${frameEl.__panY}px) scale(${frameEl.__zoom})`;
}

function _wireGraphDragAndWheel(frameEl) {
  if (frameEl.__wired) return; // don't double-bind if re-rendered into the same frame
  frameEl.__wired = true;
  frameEl.style.cursor = 'grab';

  let dragging = false, startX = 0, startY = 0, startPanX = 0, startPanY = 0;
  frameEl.addEventListener('mousedown', (e) => {
    dragging = true;
    startX = e.clientX; startY = e.clientY;
    startPanX = frameEl.__panX; startPanY = frameEl.__panY;
    frameEl.style.cursor = 'grabbing';
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    frameEl.__panX = startPanX + (e.clientX - startX);
    frameEl.__panY = startPanY + (e.clientY - startY);
    _applyGraphTransform(frameEl);
  });
  window.addEventListener('mouseup', () => {
    dragging = false;
    frameEl.style.cursor = 'grab';
  });
  frameEl.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    frameEl.__zoom = Math.min(Math.max((frameEl.__zoom || 1) * factor, 0.2), 6);
    _applyGraphTransform(frameEl);
  }, { passive: false });
}

// Findings breakdown - deliberately NOT called "vulnerabilities": this
// tool doesn't do security scanning (no CVE checks, no exploit pattern
// matching). This is a category breakdown of the deterministic risk
// signals it actually looks for, honestly labeled.
function renderConfidenceExplainer() {
  return `<div class="graph-box" style="font-size:13.5px; color:var(--muted); line-height:1.7; display:flex; justify-content:space-between; align-items:center; gap:16px; flex-wrap:wrap;">
    <div><b style="color:var(--text);">How confidence is calculated:</b> a fixed point score based on real code signals — branching, undocumented values, silent error handling, and missing risk comments — computed before any AI runs. Not a vibe, not an AI's opinion of itself.</div>
    <button class="tech-toggle" onclick="_toggleDetail(this, 'confidenceFormula')"><span>Exact formula</span><span class="chev">▾</span></button>
    <div class="module-detail" id="confidenceFormula" style="flex-basis:100%; margin-top:0;">
      <ul style="margin:0; padding-left:20px;">
        <li>Starts at 100</li>
        <li>−5 per branch/conditional (if/for/while), capped at −40</li>
        <li>−4 per undocumented constant found, capped at −30</li>
        <li>−15 if a silent exception handler is found</li>
        <li>−10 if there are zero comments flagging risk (having none is worse than having some — it means no human ever flagged the danger)</li>
      </ul>
    </div>
  </div>`;
}

// Generic collapse/expand toggle used by module cards and inline detail
// panels — technical detail stays a click away instead of disappearing
// into a download or cluttering the page by default.
function _toggleDetail(btn, id) {
  const panel = document.getElementById(id);
  if (!panel) return;
  const isOpen = panel.classList.toggle('open');
  btn.classList.toggle('open', isOpen);
}

function renderStatCards(stats) {
  return `<div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); gap:14px; margin-bottom:8px;">
    ${stats.map(s => `
      <div class="graph-box" style="text-align:center; padding:22px 14px;">
        <div style="font-family:'Inter',sans-serif; font-size:28px; font-weight:700; color:var(--cyan); line-height:1.2;">${s.big}</div>
        <div style="font-size:12.5px; color:var(--text); margin-top:6px; line-height:1.4;">${s.label}</div>
        <div style="font-family:'IBM Plex Mono',monospace; font-size:10.5px; color:var(--muted); margin-top:8px;">${s.source}</div>
      </div>`).join('')}
  </div>`;
}

// approx USD equivalents noted explicitly - for visual comparison only, not exact
function renderIncidentChart() {
  const incidents = [
    { name: 'Queensland Health (~AU$1.2B)', usd: 790, year: '2010', detail: 'AU$98M payroll replacement; estimated ~AU$1.2B over eight years to repair, maintain and run' },
    { name: 'Southwest Airlines', usd: 800, year: '2022', detail: '16,700 flights cancelled; crew rescheduling software couldn\'t keep up after a winter storm' },
    { name: 'Knight Capital', usd: 460, year: '2012', detail: 'Obsolete code left in the codebase was triggered by a deployment gap - lost in about 45 minutes' },
    { name: 'TSB Bank (£330M)', usd: 415, year: '2018', detail: 'Core banking migration; TSB reported £330M in post-migration costs' },
  ];
  const max = Math.max(...incidents.map(i => i.usd));
  const rows = incidents.map(i => {
    const pct = (i.usd / max) * 100;
    return `<div style="margin-bottom:16px;">
      <div style="display:flex; justify-content:space-between; font-size:13px; margin-bottom:5px;">
        <span style="color:var(--text); font-weight:500;">${i.name}</span>
        <span style="color:var(--muted); font-family:'IBM Plex Mono',monospace;">~$${i.usd}M · ${i.year}</span>
      </div>
      <div style="background:var(--surface-2); border-radius:2px; height:10px; overflow:hidden;">
        <div style="background:var(--risk); height:100%; width:${pct}%; border-radius:2px;"></div>
      </div>
      <div style="font-size:12px; color:var(--muted); margin-top:5px;">${i.detail}</div>
    </div>`;
  }).join('');
  return `<div class="graph-box">${rows}<div style="font-size:11px; color:var(--muted); margin-top:4px;">Non-USD figures converted approximately, for visual comparison only.</div></div>`;
}

function renderFindingsChart(data) {
  const categories = { flagged_comment: 0, silent_failure: 0, undocumented_constants: 0, clean: 0 };
  data.modules.forEach(m => {
    if ((m.flagged_comments || []).length) categories.flagged_comment++;
    else if (m.has_bare_except) categories.silent_failure++;
    else if ((m.magic_numbers || []).length) categories.undocumented_constants++;
    else categories.clean++;
  });

  const total = data.modules.length || 1;
  const colors = { flagged_comment: '#9A5B00', silent_failure: '#D13B4A', undocumented_constants: '#1F4BD1', clean: '#12794A' };
  const labels = { flagged_comment: 'Flagged risky comments', silent_failure: 'Silent failure handling', undocumented_constants: 'Undocumented constants', clean: 'No red flags found' };

  let cumulative = 0;
  const R = 60, CX = 70, CY = 70, STROKE = 26;
  const circumference = 2 * Math.PI * R;
  let segments = '';
  for (const key of Object.keys(categories)) {
    const count = categories[key];
    if (!count) continue;
    const frac = count / total;
    const dash = frac * circumference;
    const gap = circumference - dash;
    const offset = circumference * 0.25 - cumulative; // start at top
    segments += `<circle cx="${CX}" cy="${CY}" r="${R}" fill="none" stroke="${colors[key]}" stroke-width="${STROKE}"
      stroke-dasharray="${dash} ${gap}" stroke-dashoffset="${offset}" transform="rotate(-90 ${CX} ${CY})" />`;
    cumulative += dash;
  }

  const legendHtml = Object.keys(categories).filter(k => categories[k]).map(key =>
    `<div style="display:flex; align-items:center; gap:8px; margin-bottom:8px; font-size:13.5px;">
      <span style="width:11px; height:11px; border-radius:3px; background:${colors[key]}; display:inline-block;"></span>
      <span style="color:var(--text);">${categories[key]}</span>
      <span style="color:var(--muted);">${escapeHtml(labels[key])}</span>
    </div>`
  ).join('');

  return `
    <div class="graph-box" style="display:flex; gap:28px; align-items:center; flex-wrap:wrap;">
      <svg width="140" height="140" viewBox="0 0 140 140">${segments}
        <circle cx="${CX}" cy="${CY}" r="${R - STROKE / 2 - 2}" fill="var(--surface-2)" />
        <text x="${CX}" y="${CY - 4}" text-anchor="middle" fill="var(--text)" font-size="20" font-weight="600" font-family="Inter">${total}</text>
        <text x="${CX}" y="${CY + 14}" text-anchor="middle" fill="var(--muted)" font-size="10" font-family="IBM Plex Mono">files</text>
      </svg>
      <div>
        <div style="font-family:'IBM Plex Mono', monospace; font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:0.06em; margin-bottom:10px;">Findings breakdown <span style="color:var(--muted); text-transform:none; letter-spacing:0;">(not a security scan — see "why not just Claude")</span></div>
        ${legendHtml}
      </div>
    </div>`;
}

function graphZoomIn(frameEl) {
  frameEl.__zoom = Math.min((frameEl.__zoom || 1) * 1.25, 6);
  _applyGraphTransform(frameEl);
}
function graphZoomOut(frameEl) {
  frameEl.__zoom = Math.max((frameEl.__zoom || 1) / 1.25, 0.2);
  _applyGraphTransform(frameEl);
}
function graphReset(frameEl) {
  frameEl.__zoom = 1;
  frameEl.__panX = 20;
  frameEl.__panY = 20;
  _applyGraphTransform(frameEl);
}

function openGraphFullSize(frameEl) {
  const src = frameEl.__mermaidSrc;
  const title = frameEl.__title || 'Dependency Graph';
  if (!src) return;
  const w = window.open('', '_blank');
  w.document.write(`<!DOCTYPE html><html><head><title>${title}</title>
    <meta charset="UTF-8">
    <style>
      body { margin:0; background:#E3E4E0; height:100vh; overflow:hidden; cursor:grab; }
      #inner { display:inline-block; transform-origin:0 0; }
      .toolbar { position:fixed; bottom:16px; right:16px; display:flex; gap:8px; z-index:10; }
      .toolbar button { font-family:monospace; font-size:14px; background:#F3F3F0; border:1px solid #BDBFB8; color:#1C1F22; padding:8px 14px; border-radius:4px; cursor:pointer; }
    </style>
    <script src="https://cdnjs.cloudflare.com/ajax/libs/mermaid/10.9.0/mermaid.min.js"></script>
    </head><body>
    <div id="inner"><div class="mermaid" id="fg">${src}</div></div>
    <div class="toolbar">
      <button onclick="z(0.8)">−</button>
      <button onclick="z(1.25)">+</button>
      <button onclick="reset()">Reset</button>
    </div>
    <script>
      mermaid.initialize({ theme: 'neutral' });
      let zoom = 1, panX = 40, panY = 40;
      function apply() { document.getElementById('inner').style.transform = 'translate('+panX+'px,'+panY+'px) scale('+zoom+')'; }
      function z(f) { zoom = Math.min(Math.max(zoom * f, 0.15), 8); apply(); }
      function reset() { zoom = 1; panX = 40; panY = 40; apply(); }
      mermaid.run({ querySelector: '#fg' }).then(apply);

      let dragging = false, sx = 0, sy = 0, spx = 0, spy = 0;
      document.body.addEventListener('mousedown', e => { dragging = true; sx = e.clientX; sy = e.clientY; spx = panX; spy = panY; document.body.style.cursor = 'grabbing'; });
      window.addEventListener('mousemove', e => { if (!dragging) return; panX = spx + (e.clientX - sx); panY = spy + (e.clientY - sy); apply(); });
      window.addEventListener('mouseup', () => { dragging = false; document.body.style.cursor = 'grab'; });
      document.body.addEventListener('wheel', e => { e.preventDefault(); z(e.deltaY < 0 ? 1.12 : 0.89); }, { passive: false });
    </script>
    </body></html>`);
  w.document.close();
}

// The actual deliverable for the "Yes, help me build one" paid CTA.
// Combines pieces that already exist (quick-win/bigger-effort grouping,
// the cost/timeline formula) into one phased document - this is real,
// not a placeholder, so there's something to actually send once someone
// reaches out, not a blank page under time pressure.
function generateFullRoadmap(data, teamSize, dayRate) {
  teamSize = teamSize || 2;
  dayRate = dayRate || 800;
  const DAYS_PER_EFFORT_POINT = 1.5;

  const isOrgScan = Array.isArray(data.ranked_repos);
  const items = isOrgScan ? data.ranked_repos : data.modules;
  const nameOf = (x) => isOrgScan ? `${x.org}/${x.repo}` : x.path;
  const effortOf = (x) => isOrgScan
    ? Math.log2(x.total_files_matched + 2)
    : Math.log2((x.functions.length || 1) + 2);
  const confOf = (x) => isOrgScan ? x.avg_confidence : x.confidence;

  const withEffort = items.map(x => ({
    name: nameOf(x), confidence: confOf(x), effort: effortOf(x),
    risk: 100 - confOf(x),
  }));

  const quickWins = withEffort.filter(x => x.risk >= 25 && x.effort <= 5).sort((a,b) => a.effort - b.effort);
  const biggerEfforts = withEffort.filter(x => x.risk >= 25 && x.effort > 5).sort((a,b) => b.risk - a.risk);
  const steady = withEffort.filter(x => x.risk < 25);

  const phaseDays = (arr) => Math.round(arr.reduce((s, x) => s + x.effort, 0) * DAYS_PER_EFFORT_POINT) || 0;
  const phaseCost = (days) => days * dayRate;
  const phaseWeeks = (days) => Math.round(days / teamSize / 5 * 10) / 10;

  const p1Days = phaseDays(quickWins), p2Days = phaseDays(biggerEfforts);
  const lines = [];
  lines.push(`# Modernization Roadmap`);
  lines.push(`\nBased on: ${isOrgScan ? data.orgs.join(', ') : data.repo}`);
  lines.push(`Assumptions: ${teamSize} developers, $${dayRate}/day per developer. Effort is a rough proxy from file/function counts, not real complexity - use this to start a planning conversation, not as a committed estimate.\n`);

  lines.push(`## Phase 1 — Quick Wins (${quickWins.length} items)`);
  lines.push(`Estimated ${p1Days} developer-days (~${phaseWeeks(p1Days)} weeks with ${teamSize} devs, ~$${phaseCost(p1Days).toLocaleString()})\n`);
  quickWins.forEach((x, i) => lines.push(`${i+1}. **${x.name}** — ${x.confidence}/100 confidence`));

  lines.push(`\n## Phase 2 — Bigger Efforts (${biggerEfforts.length} items)`);
  lines.push(`Estimated ${p2Days} developer-days (~${phaseWeeks(p2Days)} weeks with ${teamSize} devs, ~$${phaseCost(p2Days).toLocaleString()})\n`);
  biggerEfforts.forEach((x, i) => lines.push(`${i+1}. **${x.name}** — ${x.confidence}/100 confidence`));

  lines.push(`\n## Monitor, Don't Prioritize (${steady.length} items)`);
  lines.push(`Confidence looks fine for now - revisit on your next quarterly scan, not urgent.\n`);
  steady.slice(0, 10).forEach(x => lines.push(`- ${x.name} (${x.confidence}/100)`));
  if (steady.length > 10) lines.push(`- ...and ${steady.length - 10} more`);

  lines.push(`\n## Total`);
  lines.push(`~${p1Days + p2Days} developer-days across Phase 1 + 2, ~$${phaseCost(p1Days + p2Days).toLocaleString()} at your inputs above.`);
  lines.push(`\n---\n_Generated by greybox. This is a starting sequence based on file-level signals - a real roadmap conversation should validate this against actual code complexity and business priority._`);

  return lines.join('\n');
}

function generateMarkdownReport(data) {
  const lines = [];
  lines.push(`# greybox Assessment Report`);
  lines.push(`\nRepo scanned: ${data.repo} (${data.language}, ${data.files_scanned} of ${data.files_available} files)\n`);

  const avgConf = Math.round(data.modules.reduce((s, m) => s + m.confidence, 0) / data.modules.length);
  const highRisk = data.modules.filter(m => m.confidence < 50).length;
  const repoEffort = data.modules.reduce((s, m) => s + Math.log2((m.functions.length || 1) + 2), 0);
  const estDays = Math.round(repoEffort * 1.5) || 1;

  lines.push(`## Executive Summary\n`);
  lines.push(`- **Average confidence:** ${avgConf}/100`);
  lines.push(`- **High-risk files (below 50/100):** ${highRisk} of ${data.modules.length}`);
  lines.push(`- **Rough estimate:** ~${estDays} developer-days total (napkin estimate based on file/function `
              + `counts, not real complexity — 1 developer-day ≈ 1 "effort point" × 1.5, adjust for your `
              + `team: divide by team size for calendar days, multiply by daily rate for cost)\n`);

  lines.push(`## What To Do Next\n`);
  lines.push(`_The riskiest files, ranked lowest-confidence-first, each with a direct first action._\n`);
  data.modules.slice(0, 5).forEach((m, i) => {
    lines.push(`${i + 1}. \`${m.path}\` — ${m.confidence}/100 confidence. **First action:** ${m.suggested_next_steps[0]}`);
  });

  lines.push(`\n## Dependency Graph\n`);
  lines.push('```mermaid');
  lines.push(buildMermaidSource(data.dependency_graph));
  lines.push('```\n');

  lines.push(`## Architecture Diagram (by folder)\n`);
  lines.push(`_A higher-level view than the file-by-file graph above: files grouped by folder, showing how those groups connect. Built from the same import data, just aggregated — not a new analysis pass._\n`);
  const archGraph = data.architecture_by_folder || {};
  if (Object.values(archGraph).some(deps => deps.length)) {
    lines.push('```mermaid');
    lines.push(buildMermaidSource(archGraph));
    lines.push('```\n');
  } else {
    lines.push(`_Everything scanned lives in one folder, or nothing links across folders — nothing to diagram here.\n`);
  }

  lines.push(`## Entry-Point Flow\n`);
  lines.push(`_Reachability from files nothing else in this scan imports (a reasonable proxy for an entry point), traced through the import graph. This is **not a traced runtime call sequence** — it can't know what actually executes first or in what order. It's an honestly-scoped signal: "if you start reading here, this is what becomes reachable," nothing more._\n`);
  const flow = data.entry_point_flow || { entry_points: [], reachable_from: {}, unreached: [] };
  flow.entry_points.forEach(entry => {
    const reached = flow.reachable_from[entry] || [];
    lines.push(reached.length
      ? `- **${entry}** reaches: ${reached.join(', ')}`
      : `- **${entry}** reaches nothing else in this scan (standalone script, or dead code worth a second look)`);
  });
  if (flow.unreached && flow.unreached.length) {
    lines.push(`\n**Not an entry point, and nothing reaches it either:** ${flow.unreached.join(', ')} — worth checking if this is actually used anywhere, or safe to remove.\n`);
  }

  lines.push(`## Module-by-Module Findings\n`);
  data.modules.forEach((m) => {
    lines.push(`### \`${m.path}\``);
    lines.push(`- **Confidence: ${m.confidence}/100**`);
    lines.push(`- Functions: ${m.functions.join(', ') || 'none detected'}`);
    lines.push(`- Depends on: ${(data.dependency_graph[m.module] || []).join(', ') || 'none found in this repo'}`);
    lines.push(`- Undocumented constants found: ${m.magic_numbers.join(', ') || 'none'}`);
    if (m.has_bare_except) lines.push(`- ⚠️ Silently swallows errors (bare except/catch found)`);
    (m.flagged_comments || []).forEach(c => lines.push(`- ⚠️ Flagged comment, line ${c.line}: \`${c.text}\``));
    lines.push(`\n**Suggested next step(s):**`);
    m.suggested_next_steps.forEach(s => lines.push(`- ${s}`));
    if (m.ai_explanation) {
      lines.push(`\n**AI explanation** _(source: ${m.ai_explanation.source})_:`);
      lines.push('```\n' + m.ai_explanation.text + '\n```');
    }
    lines.push('');
  });

  lines.push(`---\n_Generated by greybox — see github.com/itsgreybox/greybox for the full CLI tool with accurate AST-based parsing._`);
  return lines.join('\n');
}

// HTML render for the entry-point flow list - matches the markdown
// export's content and honesty framing exactly, styled to match the
// rest of the report.
function renderEntryPointFlow(data) {
  const flow = data.entry_point_flow || { entry_points: [], reachable_from: {}, unreached: [] };
  const rows = flow.entry_points.map(entry => {
    const reached = flow.reachable_from[entry] || [];
    const reachedHtml = reached.length
      ? `reaches: ${reached.map(r => `<code class="inline">${escapeHtml(r)}</code>`).join(', ')}`
      : `reaches nothing else in this scan — standalone script, or dead code worth a second look`;
    return `<div class="fact-row"><b>${escapeHtml(entry)}</b> ${reachedHtml}</div>`;
  }).join('');
  const unreachedHtml = (flow.unreached && flow.unreached.length)
    ? `<div class="risk">Not an entry point, and nothing reaches it either: ${flow.unreached.map(u => `<code class="inline">${escapeHtml(u)}</code>`).join(', ')} — worth checking if this is actually used anywhere, or safe to remove.</div>`
    : '';
  return `<div class="graph-box" style="margin-top:8px;">
    <h2 style="margin-top:0;">Entry-Point Flow</h2>
    <p class="section-note">Reachability from files nothing else in this scan imports (a reasonable proxy for an entry point), traced through the import graph. This is <b>not a traced runtime call sequence</b> — it can't know what actually executes first or in what order. It's an honestly-scoped signal: "if you start reading here, this is what becomes reachable," nothing more.</p>
    ${rows || '<div class="fact-row">No clear entry point found in this sample — every file is imported by something else in the scan.</div>'}
    ${unreachedHtml}
  </div>`;
}

// Browser-side versions of the same two functions in api/_lib/analyze.js -
// live scans get these fields from the server already; this copy exists
// so sample.html's static fixture (no server round-trip) can compute
// them itself from data.modules + data.dependency_graph.
function buildFolderArchitectureGraph(modules, dependencyGraph) {
  const folderOf = {};
  modules.forEach(m => {
    const parts = m.path.split('/');
    folderOf[m.module] = parts.length > 1 ? parts.slice(0, -1).join('/') : '(root)';
  });
  const folderGraph = {};
  Object.entries(dependencyGraph).forEach(([mod, deps]) => {
    const srcFolder = folderOf[mod];
    if (!srcFolder) return;
    if (!folderGraph[srcFolder]) folderGraph[srcFolder] = new Set();
    deps.forEach(dep => {
      const dstFolder = folderOf[dep];
      if (dstFolder && dstFolder !== srcFolder) folderGraph[srcFolder].add(dstFolder);
    });
  });
  const result = {};
  Object.entries(folderGraph).forEach(([folder, deps]) => { result[folder] = [...deps].sort(); });
  return result;
}

function buildEntryPointFlow(modules, dependencyGraph) {
  const allNames = new Set(modules.map(m => m.module));
  const imported = new Set();
  Object.values(dependencyGraph).forEach(deps => deps.forEach(d => imported.add(d)));
  const entryPoints = [...allNames].filter(n => !imported.has(n)).sort();
  const reachableFrom = {};
  entryPoints.forEach(entry => {
    const seen = new Set();
    const stack = [entry];
    while (stack.length) {
      const cur = stack.pop();
      if (seen.has(cur)) continue;
      seen.add(cur);
      (dependencyGraph[cur] || []).forEach(dep => {
        if (allNames.has(dep) && !seen.has(dep)) stack.push(dep);
      });
    }
    seen.delete(entry);
    reachableFrom[entry] = [...seen].sort();
  });
  const allReachable = new Set();
  Object.values(reachableFrom).forEach(reached => reached.forEach(n => allReachable.add(n)));
  const unreached = [...allNames].filter(n => !entryPoints.includes(n) && !allReachable.has(n)).sort();
  return { entry_points: entryPoints, reachable_from: reachableFrom, unreached };
}

// Reframes signals the scan ALREADY computed, based on the stated
// modernization goal - never invents a new score or claims a new
// analysis pass. "monolith_breakup" uses real dependency fan-in (how
// many other files import each module) - that's a genuinely different,
// honest lens on the same data, not decoration.
function renderGoalInsight(goal, data) {
  if (!goal || goal === 'assessment' || !data || !data.modules) return '';

  const fanIn = {};
  data.modules.forEach(m => { fanIn[m.module] = 0; });
  Object.values(data.dependency_graph || {}).forEach(deps => {
    deps.forEach(d => { if (d in fanIn) fanIn[d] = (fanIn[d] || 0) + 1; });
  });

  let title, note, ranked;
  if (goal === 'monolith_breakup') {
    title = '🧩 Goal: break apart a monolith — hardest files to extract';
    note = 'Ranked by how many other files in this scan depend on them, not by risk score. A file can be perfectly clean code and still be the hardest one to pull into its own service if half the codebase imports it.';
    ranked = [...data.modules].sort((a, b) => (fanIn[b.module] || 0) - (fanIn[a.module] || 0)).slice(0, 5)
      .map(m => `<div class="fact-row"><b>${escapeHtml(m.path)}</b> — imported by ${fanIn[m.module] || 0} other file(s) in this scan</div>`).join('');
  } else if (goal === 'cloud_migration' || goal === 'containerize') {
    title = goal === 'containerize' ? '📦 Goal: containerize — audit these for hardcoded environment assumptions first' : '☁️ Goal: cloud migration — audit these for hardcoded environment assumptions first';
    note = 'Ranked by count of undocumented hardcoded values, not overall risk score. A hardcoded path, port, or timeout is exactly what silently breaks during a lift-and-shift, even in files that otherwise look fine.';
    ranked = [...data.modules].filter(m => m.magic_numbers.length).sort((a, b) => b.magic_numbers.length - a.magic_numbers.length).slice(0, 5)
      .map(m => `<div class="fact-row"><b>${escapeHtml(m.path)}</b> — ${m.magic_numbers.length} undocumented value(s)</div>`).join('')
      || '<div class="fact-row">No files with undocumented hardcoded values found in this scan.</div>';
  } else if (goal === 'version_upgrade') {
    title = '⬆️ Goal: version upgrade — highest-blast-radius files if their behavior changes';
    note = 'Ranked by dependency fan-in — these are the files most likely to break something else if a version bump changes how they behave, regardless of how risky their own code looks.';
    ranked = [...data.modules].sort((a, b) => (fanIn[b.module] || 0) - (fanIn[a.module] || 0)).slice(0, 5)
      .map(m => `<div class="fact-row"><b>${escapeHtml(m.path)}</b> — ${fanIn[m.module] || 0} other file(s) depend on this</div>`).join('');
  } else {
    return '';
  }

  return `<div class="graph-box" style="border-left:3px solid var(--cyan); margin-bottom:16px;">
    <h2 style="margin-top:0; font-size:18px;">${title}</h2>
    <p class="section-note">${note}</p>
    ${ranked}
  </div>`;
}

function _estimateEffort(m) {
  // Heuristic: more distinct issues to fix = more effort. A file with
  // one magic number and nothing else is a quick win; a file with
  // magic numbers AND a silent exception AND a flagged comment is not.
  let effort = m.suggested_next_steps.length * 2;
  effort += Math.min(m.magic_numbers.length, 6) * 0.5;
  effort += m.has_bare_except ? 2 : 0;
  return effort;
}

// Turns the raw "SUMMARY: ... RISKS: ... UNCERTAIN_ABOUT: ..." text block
// into actual structured HTML - labeled sections, real bullet lists, real
// bold - instead of dumping one hard-to-read wall of text in a <pre>.
function renderAiExplanation(explanation) {
  if (!explanation) return '';
  const text = explanation.text || '';
  const source = explanation.source || '';

  const sectionNames = ['SUMMARY', 'RISKS', 'UNCERTAIN_ABOUT'];
  const sections = {};
  let current = null;
  text.split('\n').forEach(line => {
    const match = sectionNames.find(name => line.trim().startsWith(name + ':'));
    if (match) {
      current = match;
      sections[current] = [line.trim().slice(match.length + 1).trim()];
    } else if (current) {
      sections[current].push(line);
    }
  });

  // fallback: if parsing found nothing structured, just show the raw text safely
  if (!Object.keys(sections).length) {
    return `<div class="ai-box"><div class="ai-source">AI explanation (source: ${escapeHtml(source)})</div>
      <div class="ai-body">${escapeHtml(text)}</div></div>`;
  }

  const mdBoldToHtml = (s) => escapeHtml(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`(.+?)`/g, '<code class="inline">$1</code>');

  const renderBlock = (label, colorClass, lines) => {
    const joined = (lines || []).join('\n').trim();
    if (!joined) return '';
    const bulletLines = joined.split('\n').map(l => l.trim()).filter(Boolean);
    const isBulletList = bulletLines.some(l => l.startsWith('-'));
    let body;
    if (isBulletList) {
      body = '<ul class="ai-list">' + bulletLines.map(l =>
        `<li>${mdBoldToHtml(l.replace(/^-\s*/, ''))}</li>`
      ).join('') + '</ul>';
    } else {
      body = `<div class="ai-para">${mdBoldToHtml(joined)}</div>`;
    }
    return `<div class="ai-section"><div class="ai-label ${colorClass}">${label}</div>${body}</div>`;
  };

  return `<div class="ai-box">
    <div class="ai-source">AI explanation <span>(source: ${escapeHtml(source)})</span></div>
    ${renderBlock('What it does', 'ai-summary', sections.SUMMARY)}
    ${renderBlock('Risks', 'ai-risks', sections.RISKS)}
    ${renderBlock("What's genuinely uncertain", 'ai-uncertain', sections.UNCERTAIN_ABOUT)}
  </div>`;
}

function renderExecutiveSummary(data) {
  const mods = data.modules;
  const total = mods.length;
  const high = mods.filter(m => m.confidence < 45).length;
  const moderate = mods.filter(m => m.confidence >= 45 && m.confidence < 70).length;
  const low = total - high - moderate;
  const avgConf = Math.round(mods.reduce((s, m) => s + m.confidence, 0) / total);
  let verdict;
  if (high === 0) verdict = `Overall, this codebase is in reasonable shape — nothing here needs urgent attention.`;
  else if (high <= 2) verdict = `Overall, this codebase is mostly fine, with a small number of files that need attention before you touch them.`;
  else verdict = `Overall, a meaningful share of this codebase is risky to change without care — worth budgeting real time before any major work here.`;

  const entryCount = (data.entry_point_flow && data.entry_point_flow.entry_points || []).length;
  const unreachedCount = (data.entry_point_flow && data.entry_point_flow.unreached || []).length;
  const folderCount = data.architecture_by_folder ? Object.keys(data.architecture_by_folder).length : 0;
  const keyFactsParts = [];
  if (folderCount > 1) keyFactsParts.push(`organized across <b>${folderCount} folders</b>`);
  if (entryCount) keyFactsParts.push(`<b>${entryCount}</b> likely entry point${entryCount !== 1 ? 's' : ''} found`);
  if (unreachedCount) keyFactsParts.push(`<b>${unreachedCount}</b> file${unreachedCount !== 1 ? 's' : ''} neither an entry point nor reached by one — worth a look`);
  const keyFactsHtml = keyFactsParts.length
    ? `<p style="font-size:13px; color:var(--muted); margin:0 0 16px;">${keyFactsParts.join(' · ')}. See the diagrams and entry-point flow below for detail.</p>`
    : '';

  return `<div class="graph-box" style="margin-bottom:16px;">
    <div style="display:flex; justify-content:space-between; align-items:baseline; flex-wrap:wrap; gap:10px; margin-bottom:14px;">
      <h2 style="margin:0;">Executive summary</h2>
      <span style="font-family:'IBM Plex Mono', monospace; font-size:13px; color:var(--muted);">${total} files scanned · ${avgConf}/100 average confidence</span>
    </div>
    <p style="font-size:14.5px; margin:0 0 8px;">${verdict}</p>
    ${keyFactsHtml}
    <div style="display:flex; gap:10px; flex-wrap:wrap;">
      <div onclick="filterModulesByRisk('high')" style="cursor:pointer; flex:1; min-width:140px; background:rgba(209,59,74,0.08); border-left:3px solid #D13B4A; border-radius:0 8px 8px 0; padding:12px 14px; transition:background 0.15s ease;" onmouseover="this.style.background='rgba(209,59,74,0.16)'" onmouseout="this.style.background='rgba(209,59,74,0.08)'">
        <div style="font-family:'Inter', sans-serif; font-size:22px; font-weight:700; color:#D13B4A;">${high}</div>
        <div style="font-size:12.5px; color:var(--muted);">High risk — handle with care ${high ? '→' : ''}</div>
      </div>
      <div onclick="filterModulesByRisk('moderate')" style="cursor:pointer; flex:1; min-width:140px; background:var(--amber-dim); border-left:3px solid var(--amber); border-radius:0 8px 8px 0; padding:12px 14px; transition:background 0.15s ease;" onmouseover="this.style.background='rgba(240,166,58,0.22)'" onmouseout="this.style.background='var(--amber-dim)'">
        <div style="font-family:'Inter', sans-serif; font-size:22px; font-weight:700; color:var(--amber);">${moderate}</div>
        <div style="font-size:12.5px; color:var(--muted);">Moderate risk ${moderate ? '→' : ''}</div>
      </div>
      <div onclick="filterModulesByRisk('low')" style="cursor:pointer; flex:1; min-width:140px; background:rgba(111,224,160,0.08); border-left:3px solid var(--good); border-radius:0 8px 8px 0; padding:12px 14px; transition:background 0.15s ease;" onmouseover="this.style.background='rgba(111,224,160,0.16)'" onmouseout="this.style.background='rgba(111,224,160,0.08)'">
        <div style="font-family:'Inter', sans-serif; font-size:22px; font-weight:700; color:var(--good);">${low}</div>
        <div style="font-size:12.5px; color:var(--muted);">Low risk — safe to leave alone ${low ? '→' : ''}</div>
      </div>
    </div>
  </div>`;
}

function renderPriorityBanner(data) {
  // Take the highest-risk files (lowest confidence), then present THOSE
  // in easy-to-hard order - quick wins first, bigger multi-issue files
  // later - rather than just riskiest-first, since "here's your hardest
  // problem first" is a worse place to start than a real quick win.
  const riskPool = data.modules.slice(0, 8);
  const top3 = [...riskPool].sort((a, b) => _estimateEffort(a) - _estimateEffort(b)).slice(0, 3);
  const order = top3.map(m => m.path.split('/').pop()).join(' → ');
  const repoLabel = data.repo || 'this codebase';
  const talkToUsMsg = encodeURIComponent(
    `I ran greybox on ${repoLabel} and would like help sequencing this into a full roadmap - quick wins first, then bigger effort items.`
  );

  let html = `<div class="priority-banner">
    <div class="label">What to do next — easiest wins first</div>
    <div class="headline">Start with <b>${escapeHtml(order)}</b> — quick, low-effort fixes among your highest-risk files, ordered so you build momentum before tackling anything bigger.</div>`;
  top3.forEach((m, i) => {
    html += `<div class="step-row"><b>${i + 1}. ${escapeHtml(m.path)}</b> (${m.confidence}/100 confidence, ${m.suggested_next_steps.length} step${m.suggested_next_steps.length !== 1 ? 's' : ''} to fix) — ${escapeHtml(m.suggested_next_steps[0])}</div>`;
  });
  html += `
    <div class="roadmap-cta">
      <p>This ranks individual files. Want it turned into a <b>full roadmap</b> — sequenced from quick wins to bigger-effort items, with rough effort sizing?</p>
      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        <button class="cta filled" style="cursor:pointer; border:none; font-family:inherit;" onclick="openExecutiveRoadmapPDF()">Get executive summary (PDF) →</button>
        <button class="cta" style="cursor:pointer; border:1px solid var(--line); background:none; font-family:inherit; color:var(--muted);" onclick="downloadFullRoadmap()">Technical version (Markdown)</button>
        <a class="cta" href="contact.html?prefill=${talkToUsMsg}">Want it customized? Talk to us →</a>
      </div>
    </div>
  </div>`;
  return html;
}

// Executive-ready PDF via browser print (no external library dependency -
// more reliable than loading a PDF-generation library in this environment).
// Business language, not engineering jargon - a CTO/CFO reading this
// doesn't need "confidence score," they need "risk level" and "investment."
// Real .docx export - a .docx file is just a ZIP of XML files, so this
// builds the minimum valid structure using JSZip (loaded via CDN) rather
// than a heavier library that would need a build step.
function _docxEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function _buildDocxXml(title, subtitle, sections) {
  let body = `<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>${_docxEscape(title)}</w:t></w:r></w:p>`;
  body += `<w:p><w:r><w:rPr><w:i/><w:color w:val="666666"/></w:rPr><w:t>${_docxEscape(subtitle)}</w:t></w:r></w:p>`;
  sections.forEach(sec => {
    body += `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${_docxEscape(sec.heading)}</w:t></w:r></w:p>`;
    (sec.lines || []).forEach(line => {
      body += `<w:p><w:r><w:t>${_docxEscape(line)}</w:t></w:r></w:p>`;
    });
  });
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${body}<w:sectPr/></w:body></w:document>`;
}

async function downloadFullRoadmapDocx() {
  const data = window.__lastScanData || window.__lastOrgData;
  if (!data) return;
  const teamInput = document.getElementById('repoTeamSizeInput') || document.getElementById('teamSizeInput');
  const rateInput = document.getElementById('repoDayRateInput') || document.getElementById('dayRateInput');
  const teamSize = Math.max(1, parseInt(teamInput && teamInput.value) || 2);
  const dayRate = Math.max(0, parseInt(rateInput && rateInput.value) || 800);

  const md = generateFullRoadmap(data, teamSize, dayRate);
  // Reuse the already-generated markdown, split into sections by ## headers
  const blocks = md.split(/\n(?=## )/);
  const title = blocks[0].split('\n')[0].replace(/^#\s*/, '');
  const subtitle = blocks[0].split('\n').slice(1).join(' ').trim();
  const sections = blocks.slice(1).map(b => {
    const lines = b.split('\n').filter(l => l.trim());
    return { heading: lines[0].replace(/^##\s*/, ''), lines: lines.slice(1) };
  });

  const xml = _buildDocxXml(title, subtitle, sections);
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;

  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypes);
  zip.folder('_rels').file('.rels', rootRels);
  zip.folder('word').file('document.xml', xml);
  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  const name = (data.repo || (data.orgs || ['roadmap']).join('-')).replace(/\//g, '-');
  triggerDownload(blob, `greybox-roadmap-${name}.docx`);
}

function downloadFullRoadmap() {
  const data = window.__lastScanData || window.__lastOrgData;
  if (!data) return;
  const teamInput = document.getElementById('repoTeamSizeInput') || document.getElementById('teamSizeInput');
  const rateInput = document.getElementById('repoDayRateInput') || document.getElementById('dayRateInput');
  const teamSize = Math.max(1, parseInt(teamInput && teamInput.value) || 2);
  const dayRate = Math.max(0, parseInt(rateInput && rateInput.value) || 800);
  const md = generateFullRoadmap(data, teamSize, dayRate);
  const name = (data.repo || (data.orgs || ['roadmap']).join('-')).replace(/\//g, '-');
  triggerDownload(new Blob([md], { type: 'text/markdown' }), `greybox-roadmap-${name}.md`);
}

function openExecutiveRoadmapPDF() {
  const data = window.__lastScanData || window.__lastOrgData;
  if (!data) return;
  const teamInput = document.getElementById('repoTeamSizeInput') || document.getElementById('teamSizeInput');
  const rateInput = document.getElementById('repoDayRateInput') || document.getElementById('dayRateInput');
  const teamSize = Math.max(1, parseInt(teamInput && teamInput.value) || 2);
  const dayRate = Math.max(0, parseInt(rateInput && rateInput.value) || 800);
  const DAYS_PER_EFFORT_POINT = 1.5;

  const isOrgScan = Array.isArray(data.ranked_repos);
  const items = isOrgScan ? data.ranked_repos : data.modules;
  const nameOf = (x) => isOrgScan ? `${x.org}/${x.repo}` : x.path;
  const effortOf = (x) => isOrgScan ? Math.log2(x.total_files_matched + 2) : Math.log2((x.functions.length || 1) + 2);
  const confOf = (x) => isOrgScan ? x.avg_confidence : x.confidence;

  const withEffort = items.map(x => ({ name: nameOf(x), confidence: confOf(x), effort: effortOf(x), risk: 100 - confOf(x) }));
  const quickWins = withEffort.filter(x => x.risk >= 25 && x.effort <= 5);
  const biggerEfforts = withEffort.filter(x => x.risk >= 25 && x.effort > 5);
  const steady = withEffort.filter(x => x.risk < 25);

  const phaseDays = (arr) => Math.round(arr.reduce((s, x) => s + x.effort, 0) * DAYS_PER_EFFORT_POINT) || 0;
  const p1Days = phaseDays(quickWins), p2Days = phaseDays(biggerEfforts);
  const totalDays = p1Days + p2Days;
  const totalCost = totalDays * dayRate;
  const totalWeeks = Math.round(totalDays / teamSize / 5 * 10) / 10;
  const avgConf = Math.round(withEffort.reduce((s, x) => s + x.confidence, 0) / withEffort.length);
  const riskLevel = avgConf >= 70 ? 'Low' : avgConf >= 45 ? 'Moderate' : 'High';
  const riskColor = avgConf >= 70 ? '#2E8B57' : avgConf >= 45 ? '#C77800' : '#B3261E';
  const subject = isOrgScan ? data.orgs.join(', ') : data.repo;
  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

  const win = window.open('', '_blank');
  win.document.write(`<!DOCTYPE html><html><head><title>Modernization Assessment — ${subject}</title>
  <meta charset="UTF-8">
  <style>
    body { font-family: Georgia, 'Times New Roman', serif; color: #1A1A1A; max-width: 800px; margin: 0 auto; padding: 60px 50px; line-height: 1.6; }
    h1 { font-family: Arial, sans-serif; font-size: 26px; margin-bottom: 4px; }
    .subtitle { font-family: Arial, sans-serif; color: #666; font-size: 13px; margin-bottom: 40px; }
    h2 { font-family: Arial, sans-serif; font-size: 16px; text-transform: uppercase; letter-spacing: 0.05em; color: #333; border-bottom: 2px solid #1A1A1A; padding-bottom: 6px; margin-top: 40px; }
    .metrics { display: flex; gap: 30px; margin: 24px 0 32px; }
    .metric { flex: 1; text-align: center; padding: 20px 10px; border: 1px solid #ddd; border-radius: 4px; }
    .metric .value { font-family: Arial, sans-serif; font-size: 30px; font-weight: bold; }
    .metric .label { font-family: Arial, sans-serif; font-size: 11px; color: #666; text-transform: uppercase; letter-spacing: 0.04em; margin-top: 6px; }
    .phase-summary { background: #F7F7F5; border-left: 4px solid #1A1A1A; padding: 16px 20px; margin: 16px 0; }
    .phase-summary b { display: block; font-family: Arial, sans-serif; font-size: 14px; margin-bottom: 4px; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
    th { font-family: Arial, sans-serif; text-align: left; font-size: 11px; text-transform: uppercase; color: #666; border-bottom: 1px solid #ccc; padding: 8px 6px; }
    td { padding: 8px 6px; border-bottom: 1px solid #eee; }
    .footer-note { margin-top: 50px; padding-top: 20px; border-top: 1px solid #ddd; font-size: 11px; color: #888; font-family: Arial, sans-serif; }
    .print-btn { font-family: Arial, sans-serif; position: fixed; top: 20px; right: 30px; background: #1A1A1A; color: white; border: none; padding: 10px 18px; border-radius: 4px; cursor: pointer; font-size: 13px; }
    @media print { .print-btn { display: none; } body { padding: 20px 40px; } }
  </style>
  </head><body>
  <button class="print-btn" onclick="window.print()">Save as PDF →</button>
  <h1>Legacy System Modernization Assessment</h1>
  <div class="subtitle">${subject} &nbsp;•&nbsp; Prepared ${today} &nbsp;•&nbsp; Generated by greybox</div>

  <h2>Summary</h2>
  <div class="metrics">
    <div class="metric"><div class="value" style="color:${riskColor};">${riskLevel}</div><div class="label">Overall Risk Level</div></div>
    <div class="metric"><div class="value">$${totalCost.toLocaleString()}</div><div class="label">Estimated Investment</div></div>
    <div class="metric"><div class="value">${totalWeeks} wks</div><div class="label">Estimated Timeline${isOrgScan ? '' : ''}<br>(${teamSize} engineers)</div></div>
  </div>
  <p>This assessment reviewed ${withEffort.length} ${isOrgScan ? 'repositories' : 'modules'} and found an average system health score of ${avgConf}/100. ${biggerEfforts.length + quickWins.length} items require attention before further investment in this system; ${steady.length} are in acceptable condition and do not need immediate action.</p>

  <h2>Recommended Approach</h2>
  <div class="phase-summary">
    <b>Phase 1 — Immediate, Low-Effort Fixes (${quickWins.length} items)</b>
    Estimated ${p1Days} person-days, ~$${(p1Days*dayRate).toLocaleString()}. These are fast to address and reduce risk quickly, building momentum before larger work begins.
  </div>
  <div class="phase-summary">
    <b>Phase 2 — Larger Remediation Effort (${biggerEfforts.length} items)</b>
    Estimated ${p2Days} person-days, ~$${(p2Days*dayRate).toLocaleString()}. These require dedicated planning and should be scheduled as a resourced initiative, not handled ad hoc.
  </div>
  <div class="phase-summary">
    <b>Ongoing — Monitor (${steady.length} items)</b>
    No immediate investment needed. Recommend re-assessment on a quarterly basis to catch degradation early.
  </div>

  <h2>What This Assessment Does Not Cover</h2>
  <p>This is a structural, file-level assessment, not a full code audit. Effort estimates are based on codebase size and structure, not a detailed review of business logic complexity. Some risk may depend on institutional knowledge that only current or former team members hold — this assessment identifies where that knowledge gap likely exists, but cannot recover information that was never documented.</p>

  <div class="footer-note">Prepared using greybox (greybox — legacy assessment tool). This is a starting point for planning discussions, not a committed engineering estimate. Figures should be validated with your engineering team before budget commitments are made.</div>
  </body></html>`);
  win.document.close();
}

function openTechnicalRoadmapPDF() {
  const data = window.__lastScanData || window.__lastOrgData;
  if (!data) return;
  const teamInput = document.getElementById('repoTeamSizeInput') || document.getElementById('teamSizeInput');
  const rateInput = document.getElementById('repoDayRateInput') || document.getElementById('dayRateInput');
  const teamSize = Math.max(1, parseInt(teamInput && teamInput.value) || 2);
  const dayRate = Math.max(0, parseInt(rateInput && rateInput.value) || 800);
  const DAYS_PER_EFFORT_POINT = 1.5;

  const isOrgScan = Array.isArray(data.ranked_repos);
  const items = isOrgScan ? data.ranked_repos : data.modules;
  const nameOf = (x) => isOrgScan ? `${x.org}/${x.repo}` : x.path;
  const effortOf = (x) => isOrgScan ? Math.log2(x.total_files_matched + 2) : Math.log2((x.functions.length || 1) + 2);
  const confOf = (x) => isOrgScan ? x.avg_confidence : x.confidence;

  const withEffort = items.map(x => ({ name: nameOf(x), confidence: confOf(x), effort: effortOf(x), risk: 100 - confOf(x) }));
  const quickWins = withEffort.filter(x => x.risk >= 25 && x.effort <= 5).sort((a, b) => a.effort - b.effort);
  const biggerEfforts = withEffort.filter(x => x.risk >= 25 && x.effort > 5).sort((a, b) => b.risk - a.risk);
  const steady = withEffort.filter(x => x.risk < 25);

  const phaseDays = (arr) => Math.round(arr.reduce((s, x) => s + x.effort, 0) * DAYS_PER_EFFORT_POINT) || 0;
  const phaseCost = (days) => days * dayRate;
  const phaseWeeks = (days) => Math.round(days / teamSize / 5 * 10) / 10;
  const p1Days = phaseDays(quickWins), p2Days = phaseDays(biggerEfforts);
  const subject = isOrgScan ? data.orgs.join(', ') : data.repo;
  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

  const goal = window.__modernizationGoal;
  const goalLabels = {
    assessment: 'Assessment only', version_upgrade: 'Version / dependency upgrade',
    cloud_migration: 'On-prem → cloud migration', containerize: 'Containerize (EKS / Kubernetes)',
    monolith_breakup: 'Break apart a monolith', other: 'Other',
  };

  const row = (x) => `<tr><td>${x.name}</td><td>${x.confidence}/100</td><td>${x.risk}</td><td>${Math.round(x.effort * 10) / 10}</td></tr>`;

  const win = window.open('', '_blank');
  win.document.write(`<!DOCTYPE html><html><head><title>Technical Roadmap — ${subject}</title>
  <meta charset="UTF-8">
  <style>
    body { font-family: Georgia, 'Times New Roman', serif; color: #1A1A1A; max-width: 850px; margin: 0 auto; padding: 60px 50px; line-height: 1.6; }
    h1 { font-family: Arial, sans-serif; font-size: 24px; margin-bottom: 4px; }
    .subtitle { font-family: Arial, sans-serif; color: #666; font-size: 13px; margin-bottom: 32px; }
    h2 { font-family: Arial, sans-serif; font-size: 15px; text-transform: uppercase; letter-spacing: 0.05em; color: #333; border-bottom: 2px solid #1A1A1A; padding-bottom: 6px; margin-top: 34px; }
    .phase-summary { background: #F7F7F5; border-left: 4px solid #1A1A1A; padding: 14px 18px; margin: 14px 0; font-family: Arial, sans-serif; font-size: 13px; }
    .phase-summary b { display: block; font-size: 14px; margin-bottom: 4px; font-family: inherit; }
    table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 12.5px; }
    th { font-family: Arial, sans-serif; text-align: left; font-size: 10.5px; text-transform: uppercase; color: #666; border-bottom: 1px solid #ccc; padding: 6px; }
    td { padding: 6px; border-bottom: 1px solid #eee; }
    .footer-note { margin-top: 40px; padding-top: 18px; border-top: 1px solid #ddd; font-size: 11px; color: #888; font-family: Arial, sans-serif; }
    .print-btn { font-family: Arial, sans-serif; position: fixed; top: 20px; right: 30px; background: #1A1A1A; color: white; border: none; padding: 10px 18px; border-radius: 4px; cursor: pointer; font-size: 13px; }
    @media print { .print-btn { display: none; } body { padding: 20px 40px; } }
  </style>
  </head><body>
  <button class="print-btn" onclick="window.print()">Save as PDF →</button>
  <h1>Technical Modernization Roadmap</h1>
  <div class="subtitle">${subject} &nbsp;•&nbsp; Goal: ${goalLabels[goal] || 'Assessment only'} &nbsp;•&nbsp; Prepared ${today} &nbsp;•&nbsp; Generated by greybox</div>
  <p style="font-family: Arial, sans-serif; font-size: 12.5px; color: #555;">Assumptions: ${teamSize} developers, $${dayRate}/day per developer. Effort is a rough proxy from file/function counts, not real complexity — use this to start a planning conversation, not as a committed estimate.</p>

  <h2>Phase 1 — Quick Wins (${quickWins.length} items)</h2>
  <p style="font-family: Arial, sans-serif; font-size: 12.5px;">Estimated ${p1Days} developer-days (~${phaseWeeks(p1Days)} weeks with ${teamSize} devs, ~$${phaseCost(p1Days).toLocaleString()})</p>
  <table><tr><th>Item</th><th>Confidence</th><th>Risk</th><th>Effort</th></tr>${quickWins.map(row).join('') || '<tr><td colspan="4">None in this scan.</td></tr>'}</table>

  <h2>Phase 2 — Bigger Efforts (${biggerEfforts.length} items)</h2>
  <p style="font-family: Arial, sans-serif; font-size: 12.5px;">Estimated ${p2Days} developer-days (~${phaseWeeks(p2Days)} weeks with ${teamSize} devs, ~$${phaseCost(p2Days).toLocaleString()})</p>
  <table><tr><th>Item</th><th>Confidence</th><th>Risk</th><th>Effort</th></tr>${biggerEfforts.map(row).join('') || '<tr><td colspan="4">None in this scan.</td></tr>'}</table>

  <h2>Monitor, Don't Prioritize (${steady.length} items)</h2>
  <p style="font-family: Arial, sans-serif; font-size: 12.5px;">Confidence looks fine for now — revisit on your next quarterly scan, not urgent.</p>
  <table><tr><th>Item</th><th>Confidence</th><th>Risk</th><th>Effort</th></tr>${steady.slice(0, 15).map(row).join('') || '<tr><td colspan="4">None.</td></tr>'}</table>
  ${steady.length > 15 ? `<p style="font-family: Arial, sans-serif; font-size: 11.5px; color: #888;">...and ${steady.length - 15} more in the full JSON/Markdown export.</p>` : ''}

  <h2>Total</h2>
  <div class="phase-summary"><b>~${p1Days + p2Days} developer-days across Phase 1 + 2</b>~$${phaseCost(p1Days + p2Days).toLocaleString()} at the inputs above.</div>

  <div class="footer-note">Prepared using greybox. This is a starting sequence based on file-level signals — a real roadmap conversation should validate this against actual code complexity and business priority. Effort estimates are not a committed engineering estimate.</div>
  </body></html>`);
  win.document.close();
}

function riskBadge(confidence) {
  const level = confidence >= 70 ? 'Low' : confidence >= 45 ? 'Moderate' : 'High';
  const color = confidence >= 70 ? 'var(--good)' : confidence >= 45 ? 'var(--amber)' : '#D13B4A';
  return `<span style="font-family:'IBM Plex Mono',monospace; font-size:10.5px; font-weight:600; color:${color}; border:1px solid ${color}; border-radius:10px; padding:2px 8px; margin-left:8px;">${level} Risk</span>`;
}

// One plain-English line summarizing the module's condition, for the
// part of the card that's always visible — a leadership reader shouldn't
// have to parse function lists or magic-number counts to know if a file
// is fine or not.
function _moduleSummaryLine(m) {
  const issues = [];
  if (m.has_bare_except) issues.push('swallows errors silently');
  if ((m.flagged_comments || []).length) issues.push('has a risk flagged directly in its own comments');
  if ((m.magic_numbers || []).length) issues.push(`has ${m.magic_numbers.length} undocumented value${m.magic_numbers.length !== 1 ? 's' : ''}`);
  if (!issues.length) return 'No structural red flags found — this file looks safe to leave alone.';
  const list = issues.length > 1 ? issues.slice(0, -1).join(', ') + ' and ' + issues[issues.length - 1] : issues[0];
  return `This file ${list}.`;
}

// Wraps the module card list in a container the executive summary's
// risk-count boxes can filter/scroll to. Shared by sample.html and any
// live scan (GitHub/GitLab/Bitbucket/ZIP) so clicking "3 high risk"
// actually goes somewhere, instead of being a static, unclickable number.
function renderModuleCardsSection(modules) {
  const cards = modules.map((m, i) => renderModuleCard(m, i)).join('');
  return `
    <div class="graph-box" style="margin-top:8px;">
      <div style="display:flex; justify-content:space-between; align-items:baseline; flex-wrap:wrap; gap:10px; margin-bottom:4px;">
        <h2 style="margin:0;">File-by-file findings</h2>
        <span id="moduleFilterStatus" style="font-size:13px; color:var(--muted);"></span>
      </div>
    </div>
    <div id="moduleCardsSection">${cards}</div>`;
}

// Called from the executive summary's risk-count boxes. tier is
// 'high' | 'moderate' | 'low' | 'all'.
function filterModulesByRisk(tier) {
  const section = document.getElementById('moduleCardsSection');
  if (!section) return; // nothing rendered yet (shouldn't happen, but don't crash the page)
  const cards = section.querySelectorAll('.module[data-risk]');
  let shown = 0;
  cards.forEach(card => {
    const match = tier === 'all' || card.getAttribute('data-risk') === tier;
    card.style.display = match ? '' : 'none';
    if (match) shown++;
  });
  const statusEl = document.getElementById('moduleFilterStatus');
  if (statusEl) {
    const tierLabel = { high: 'high-risk', moderate: 'moderate-risk', low: 'low-risk', all: '' }[tier] || '';
    statusEl.innerHTML = tier === 'all'
      ? ''
      : `Showing ${shown} ${tierLabel} file(s) — <a href="javascript:void(0)" onclick="filterModulesByRisk('all')" style="color:var(--cyan);">clear filter</a>`;
  }
  section.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function riskTier(confidence) {
  if (confidence < 45) return 'high';
  if (confidence < 70) return 'moderate';
  return 'low';
}

function renderModuleCard(m, idx) {
  const uid = 'modDetail_' + (idx != null ? idx : Math.random().toString(36).slice(2, 8)) + '_' + sanitizeId(m.path);
  const stepsHtml = m.suggested_next_steps.map(s => `<div class="next-step-row"><b>Do this:</b> ${escapeHtml(s)}</div>`).join('');
  const magicHtml = m.magic_numbers.length
    ? m.magic_numbers.slice(0, 8).join(', ') + (m.magic_numbers.length > 8 ? `, and ${m.magic_numbers.length - 8} more` : '')
    : 'none';
  const commentsHtml = (m.flagged_comments || []).length
    ? `<div class="risk">⚠️ Flagged risk in comments — line ${m.flagged_comments[0].line}: <code class="inline">${escapeHtml(m.flagged_comments[0].text)}</code></div>`
    : '';
  const aiHtml = renderAiExplanation(m.ai_explanation);
  return `
    <div class="module" data-risk="${riskTier(m.confidence)}">
      <div class="module-head">
        <span class="module-name">${escapeHtml(m.path)}</span>${riskBadge(m.confidence)}
        <span class="conf-label">${m.confidence} / 100 ${glossaryTerm('confidence', 'How safe this file is to leave alone or change, based on real code signals — not an AI guess. 100 = looks clean. Below 50 = handle with care.')}</span>
      </div>
      <div class="conf-bar"><div class="conf-fill" style="width:${m.confidence}%"></div></div>
      <div class="module-summary">${escapeHtml(_moduleSummaryLine(m))}</div>
      ${stepsHtml}
      <div style="margin-top:14px;">
        <button class="tech-toggle" onclick="_toggleModuleDetail(this, '${uid}')"><span>View technical detail</span><span class="chev">▾</span></button>
      </div>
      <div class="module-detail" id="${uid}">
        <div class="fact-row"><b>Functions:</b> ${m.functions.length ? escapeHtml(m.functions.join(', ')) : 'none detected'}</div>
        <div class="fact-row"><b>${glossaryTerm('Undocumented constants', "Numbers or values hard-coded in the file with no comment explaining what they mean or why that value was chosen — a common source of bugs when someone changes them without knowing why they were set that way.")} found:</b> ${escapeHtml(String(magicHtml))}</div>
        ${_testsLine(m)}
        ${m.has_bare_except ? `<div class="fact-row">⚠️ <b>${glossaryTerm('Silently swallows errors', 'The code catches an error but does nothing with it — no log, no alert. If something breaks here, nobody finds out until a customer complains.')}</b> (bare except/catch found)</div>` : ''}
        ${commentsHtml}
        ${aiHtml}
      </div>
    </div>`;
}


// ---- Test gap (static, name-based) ---------------------------------------
// HONESTY: not code coverage. Statuses come from file NAMES only on the live
// scanner. data.test_gap.checked === false means the scan source could not
// give us the full file list, so we say "not checked" instead of guessing.
function _testsLine(m) {
  if (m.tests === undefined || m.tests === null) return '';
  if (m.tests.status === 'none') return `<div class="fact-row"><b>Tests:</b> none found by file name <span style="color:var(--muted);">(a name-based check, not code coverage)</span></div>`;
  return `<div class="fact-row"><b>Tests:</b> found by file name: ${escapeHtml((m.tests.test_files || []).slice(0, 3).join(', '))} <span style="color:var(--muted);">(a name-based check, not code coverage)</span></div>`;
}

function renderTestGap(data) {
  const gap = data.test_gap;
  const box = (inner) => `<div class="graph-box" style="margin-top:16px;">${inner}</div>`;
  if (!gap || !gap.checked) {
    return box(`<h2 style="margin:0 0 6px;">Risky and untested</h2>
      <p class="section-note" style="margin:0;">Not checked for this scan. This source did not give greybox the full file list, so it cannot tell whether tests exist. The CLI checks this for every scan on your own machine.</p>`);
  }
  const byPath = {};
  data.modules.forEach(m => { byPath[m.path] = m; });
  const rows = gap.risky_and_untested.map(p => byPath[p]).filter(Boolean);
  const body = rows.length
    ? rows.slice(0, 8).map(m => `<div class="step-row"><b>${escapeHtml(m.path)}</b> — ${m.confidence}/100 confidence, no test found by file name</div>`).join('') +
      (rows.length > 8 ? `<div class="section-note">…and ${rows.length - 8} more.</div>` : '')
    : `<p class="section-note" style="margin:0;">No file below the Low-risk line is missing a test by this name-based check.</p>`;
  return box(`
    <h2 style="margin:0 0 6px;">Risky and untested</h2>
    <p class="section-note" style="margin:0 0 10px;">Files below the Low-risk line (confidence under 70) where no test file was found by name. <b>This is a guess from file names, not code coverage.</b> A test can exist and check nothing useful, and a file can be covered by a test greybox did not link. Read "no test found" as "worth checking before you change it".</p>
    ${body}`);
}

// B: boldly labelled MOCKUP. greybox does NOT generate tests today.
function renderTestStarterMockup() {
  return `
  <div class="graph-box" style="margin-top:16px; position:relative;">
    <span style="position:absolute; top:10px; right:10px; background:#FBE3E9; border:1px solid #D6204F; color:#8A1233; font-family:'IBM Plex Mono',monospace; font-size:11px; letter-spacing:0.05em; padding:3px 8px; border-radius:4px;">MOCKUP — ILLUSTRATIVE ONLY, NOT REAL OUTPUT</span>
    <h2 style="margin:0 0 6px;">Next step: test starters <span style="font-size:13px; color:var(--muted); font-weight:500;">(not built yet)</span></h2>
    <p class="section-note" style="margin:0 0 10px;">Idea: for the riskiest untested files, greybox would write starter tests that record what the code does today, so a later change shows up as a failing test. You would run them on your own machine, review them, and fill in real inputs. greybox does not do this yet; this is what it could look like.</p>
    <pre style="background:var(--navy); color:#CFE0FF; padding:14px 16px; border-radius:8px; overflow-x:auto; font-size:12.5px; line-height:1.55; margin:0;"><code># MOCKUP: greybox does not generate this today
# Starter for billing/pricing_engine.py (confidence 38/100, no test found)
from billing.pricing_engine import calculate_fare

def test_calculate_fare_current_behavior():
    # TODO: replace with real inputs from someone who knows this code
    result = calculate_fare(distance_km=12.5, surge=1.0)
    # First run records today's answer; a person reviews it, then it is locked in.
    assert result == RECORDED_ON_FIRST_RUN</code></pre>
    <p class="section-note" style="margin:10px 0 0;">Limits we would state up front: it records current behavior, including bugs; it needs the code to be runnable; and a person must confirm the recorded answers are the ones that matter.</p>
  </div>`;
}

function _toggleTip(el, evt) {
  if (evt) evt.stopPropagation();
  const wasOpen = el.classList.contains('tip-open');
  document.querySelectorAll('.term.tip-open').forEach(t => t.classList.remove('tip-open'));
  if (!wasOpen) el.classList.add('tip-open');
}
document.addEventListener('click', () => document.querySelectorAll('.term.tip-open').forEach(t => t.classList.remove('tip-open')));

function glossaryTerm(label, definition) {
  return `<span class="term" onclick="_toggleTip(this, event)">${escapeHtml(label)}<span class="tip">${escapeHtml(definition)}</span></span>`;
}

// Describes the actual per-language mix in a scan, e.g. "java (12) + vue (8)"
// instead of just naming the dominant language when a repo is genuinely mixed.
function describeLanguages(data) {
  const breakdown = data.languages_breakdown;
  if (!breakdown) return data.language;
  const entries = Object.entries(breakdown).sort((a, b) => b[1] - a[1]);
  if (entries.length <= 1) return data.language;
  return entries.map(([lang, count]) => `${lang} (${count})`).join(' + ');
}

function _toggleModuleDetail(btn, id) {
  const panel = document.getElementById(id);
  if (!panel) return;
  const isOpen = panel.classList.toggle('open');
  btn.classList.toggle('open', isOpen);
  btn.querySelector('span').textContent = isOpen ? 'Hide technical detail' : 'View technical detail';
}

function renderNavHtml(active) {
  const links = [
    ['case-studies.html', 'Case studies'],
    ['why.html', 'Why greybox'],
    ['self-host.html', 'Self-host'],
    ['pricing.html', 'Pricing'],
    ['contact.html', 'Contact'],
  ];
  const linkHtml = links.map(([href, label]) => {
    const cls = href === active ? 'active' : '';
    return `<a class="${cls}" href="${href}">${label}</a>`;
  }).join('');
  const liveCls = active === 'live.html' ? 'nav-cta active' : 'nav-cta';
  const sampleCls = active === 'sample.html' ? 'nav-ghost active' : 'nav-ghost';
  return `<nav class="topnav"><div class="topnav-inner">
    <a class="topnav-brand" href="index.html"><img src="assets/favicon.png" alt="" width="30" height="30" style="border-radius:7px;">greybox</a>
    <div class="topnav-links">${linkHtml}<a class="${sampleCls}" href="sample.html">Sample report</a><a class="${liveCls}" href="live.html">Try it live</a></div>
  </div></nav>`;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function renderFooterHtml() {
  return `<footer class="site-footer"><div class="site-footer-inner">
    <div class="sf-brand">
      <a class="topnav-brand" href="index.html"><img src="assets/favicon.png" alt="" width="28" height="28" style="border-radius:6px;">greybox</a>
      <p>A free, open-source first look at legacy code: a dependency graph, a confidence score per file, and a next step for each risky one.</p>
    </div>
    <div class="sf-col"><h4>Product</h4>
      <a href="sample.html">Sample report</a><a href="live.html">Scan a public repo</a><a href="pricing.html">Pricing</a><a href="self-host.html">Self-host</a></div>
    <div class="sf-col"><h4>Learn</h4>
      <a href="case-studies.html">Case studies</a><a href="why.html">Why greybox</a><a href="https://github.com/itsgreybox/greybox" target="_blank" rel="noopener noreferrer">Source on GitHub</a></div>
    <div class="sf-col"><h4>Talk to us</h4>
      <a href="contact.html">Contact</a><a href="contact.html">Request a feature</a></div>
  </div>
  <div class="site-footer-base"><span>&copy; 2026 greybox</span>
    <span>Sample reports use made-up data. Case studies are public incidents; greybox was not used on them.</span></div></footer>`;
}
(function () { const f = document.getElementById('footer-placeholder'); if (f) f.outerHTML = renderFooterHtml(); })();
