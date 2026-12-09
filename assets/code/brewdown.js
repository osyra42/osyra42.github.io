// brewdown.js
// Markdown-to-HTML converter for Coffee Byte Dev.
//
// ============================================================================
// Emit Contract
// ----------------------------------------------------------------------------
// 1. Block tags carry semantic meaning: <h1>–<h6>, <p>, <blockquote>, <pre>,
//    <details>, <hr>. A heading is never emitted as <p>.
//
// 2. Every block also carries a class describing its role: "header",
//    "paragraph", "blank", "blockquote", "code", "collapsible", "media-gallery",
//    "preserved".
//    CSS targets classes first, tags second.
//
// 3. Every element with class="header" MUST have an id. The id is the slug
//    of the heading text, generated at emit time, deduplicated. There is no
//    code path that emits class="header" without an id.
//
// 4. Inline formatting emits <span> elements with classes (bold, italic,
//    strike, underline, spoiler, copy, link, code, ...). Inline formatting
//    never mutates the enclosing block's tag or classes.
//
// 5. Attributes that carry state (data-copy, data-href, data-src,
//    data-checked) live on spans. Behavior is hydrated after render.
//
// 6. Blank lines emit <p class="blank"></p>. Whitespace is structural.
//
// 7. Whitespace is preserved verbatim. Trailing spaces, consecutive blank
//    lines, and indentation in the source are emitted as-is. The parser
//    never trims, collapses, or normalizes whitespace. If the rendered
//    output has odd spacing, the source has odd spacing.
//
// 8. Runs of lines whose leading or internal whitespace is load-bearing
//    (ASCII art, box diagrams, aligned text, tab-indented blocks) are
//    emitted inside <pre class="preserved"> so browsers never collapse
//    them. Inline formatting still runs, so links and emphasis inside
//    preserved blocks work normally. Auto-detection is conservative:
//    a line is preservable if it starts with 2+ spaces, contains a tab,
//    or contains a box-drawing character. ::raw:: and ::prose:: markers
//    force the block on or off explicitly.
// ============================================================================

const Brewdown = (function () {

    let _tocEntries = null;
    let _usedSlugs = null;

    // ------------------------------------------------------------------------
    // Utilities
    // ------------------------------------------------------------------------

    function isExternalUrl(url) {
        return /^https?:\/\//i.test(url) || url.endsWith('.pdf');
    }

    function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
    }

    function slugify(text) {
        return String(text).toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'section';
    }

    function uniqueSlug(base) {
        let slug = base;
        let n = 2;
        while (_usedSlugs.has(slug)) {
            slug = `${base}-${n++}`;
        }
        _usedSlugs.add(slug);
        return slug;
    }

    // Box-drawing block: U+2500–U+257F covers ─ │ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼
    // ═ ║ ╔ ╗ ╚ ╝ ╠ ╣ ╦ ╩ ╬ and the dashed/double variants.
    const BOX_DRAWING_RE = /[\u2500-\u257F]/;

    // Conservative preservation test. A line is "whitespace significant"
    // if its leading whitespace or content contains load-bearing spacing.
    // Trailing double-spaces in normal prose are deliberately NOT matched.
    function isPreservableLine(raw) {
        if (BOX_DRAWING_RE.test(raw)) return true;   // box art
        if (/^\s{2,}/.test(raw)) return true;         // indented line
        if (/\t/.test(raw)) return true;              // tab
        return false;
    }

    // ------------------------------------------------------------------------
    // Inline formatting
    // ------------------------------------------------------------------------
    // Each format emits a <span> with classes/attributes. No format ever
    // touches the enclosing block. Inline code is protected first.

    function parseInlineFormatting(text) {
        // Protect inline code
        const codeBlocks = [];
        text = text.replace(/`([^`]+?)`/g, function (_, code) {
            codeBlocks.push('<span class="code">' + escapeHtml(code) + '</span>');
            return `\x00CODE${codeBlocks.length - 1}\x00`;
        });

        // Styling formats
        text = text.replace(/\*\*(.+?)\*\*/g, '<span class="bold">$1</span>');
        text = text.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g,
                            '<span class="italic">$1</span>');
        text = text.replace(/__(.+?)__/g, '<span class="underline">$1</span>');
        text = text.replace(/~~(.+?)~~/g, '<span class="strike">$1</span>');

        // Stateful formats
        text = text.replace(/!!(.+?)!!/g,
            '<span class="spoiler" onclick="this.classList.toggle(\'revealed\')">$1</span>');
        text = text.replace(/\^\^(.+?)\^\^/g, function (_, content) {
            const safe = escapeHtml(content);
            return `<span class="copy" data-copy="${safe}" onclick="navigator.clipboard.writeText(this.dataset.copy);var e=this,o=e.textContent;e.textContent='Copied!';setTimeout(function(){e.textContent=o},500)">${safe}</span>`;
        });

        // Checkboxes
        text = text.replace(/\[x\]/gi, '<span class="checkbox" data-checked="true"></span>');
        text = text.replace(/\[ \]/g, '<span class="checkbox" data-checked="false"></span>');

        // Media
        text = text.replace(/!\[(.*?)\]\((.*?)\)/g, function (_, alt, url) {
            const ext = url.split('.').pop().split(/[?#]/)[0].toLowerCase();
            const img = ['jpg','jpeg','png','gif','webp','svg','bmp','ico','avif'];
            const vid = ['mp4','webm','ogg','mov'];
            const aud = ['mp3','wav','flac','aac','m4a'];
            const safeAlt = escapeHtml(alt);
            if (img.includes(ext))
                return `<span class="media" data-type="image" data-src="${url}" data-alt="${safeAlt}"></span>`;
            if (vid.includes(ext))
                return `<span class="media" data-type="video" data-src="${url}" data-alt="${safeAlt}"></span>`;
            if (aud.includes(ext))
                return `<span class="media" data-type="audio" data-src="${url}" data-alt="${safeAlt}"></span>`;
            const isZip = /\.zip(\?|#|$)/i.test(url);
            const badge = isZip ? '💾 ' : '🔗 ';
            return `<span class="file" data-href="${url}">${badge}${safeAlt || url}</span>`;
        });

        // Links
        text = text.replace(/\[(.*?)\]\((.*?)\)/g, function (_, linkText, url) {
            const external = isExternalUrl(url);
            const isZip = /\.zip(\?|#|$)/i.test(url);
            let badge = '';
            if (external) badge += '🔗 ';
            if (isZip) badge += '💾 ';
            const cls = 'link' + (external ? ' external' : '') + (isZip ? ' zip' : '');
            return `<span class="${cls}" data-href="${url}">${badge}${linkText}</span>`;
        });

        // Restore inline code
        text = text.replace(/\x00CODE(\d+)\x00/g, function (_, i) {
            return codeBlocks[parseInt(i)];
        });

        return text;
    }

    // ------------------------------------------------------------------------
    // TOC
    // ------------------------------------------------------------------------

    function renderToc(entries) {
        if (!entries || entries.length === 0) return '';
        const lines = entries.map(e => {
            const indent = e.level <= 1 ? '' : '  '.repeat(e.level - 1);
            return `${indent}<a href="#${e.slug}">${escapeHtml(e.text)}</a>`;
        });
        return `<pre class="brewdown-toc" data-brewdown-toc><strong>TABLE OF CONTENTS</strong><hr>${lines.join('\n')}</pre>`;
    }

    // ------------------------------------------------------------------------
    // Main parser
    // ------------------------------------------------------------------------

    function brewdown(markdownText, options = {}) {
        const {
            wrapInContainer = false,
            containerClass = 'brewdown-container'
        } = options;

        _tocEntries = [];
        _usedSlugs = new Set();
        let htmlContent = '';
        const lines = markdownText.trim().split(/\r?\n/);

        let inBlockquote = false;
        let inCodeBlock = false;
        let codeBlockContent = '';
        let codeBlockLang = '';
        let baseIndentRe = /^/;
        let inTable = false;
        let tableRows = [];
        let inGallery = false;
        let detailsDepth = 0;
        let inPreserved = false;
        let preservedLines = [];

        function closeOpenBlocks() {
            if (inBlockquote) { htmlContent += '</blockquote>\n'; inBlockquote = false; }
            if (inGallery) { htmlContent += '</div>\n'; inGallery = false; }
            if (inPreserved) { flushPreserved(); }
            if (inTable) { flushTable(); }
        }

        function flushTable() {
            if (tableRows.length === 0) { inTable = false; return; }
            let html = '<div class="table-wrap"><table class="table">\n';
            const indexCols = new Set();
            tableRows.forEach((row, i) => {
                const cells = row.split('|').slice(1, -1);
                if (i === 1 && cells.every(c => c.trim().match(/^[-:]+$/))) return;
                const tag = i === 0 ? 'th' : 'td';
                html += '<tr>';
                cells.forEach((cell, colIdx) => {
                    const trimmed = cell.trim();
                    if (i === 0 && trimmed === '#') indexCols.add(colIdx);
                    const cls = indexCols.has(colIdx) ? ' class="col-index"' : '';
                    html += `<${tag}${cls}>${parseInlineFormatting(trimmed)}</${tag}>`;
                });
                html += '</tr>\n';
            });
            html += '</table></div>\n';
            htmlContent += html;
            tableRows = [];
            inTable = false;
        }

        // A "preserved" block is a run of lines whose leading or internal
        // whitespace is load-bearing. Contents are emitted inside a
        // <pre class="preserved"> so browsers never collapse them.
        // Inline formatting still runs so links and emphasis work.
        function flushPreserved() {
            if (preservedLines.length === 0) {
                inPreserved = false;
                return;
            }
            const joined = preservedLines.join('\n');
            const rendered = parseInlineFormatting(joined);
            htmlContent += `<pre class="preserved">${rendered}</pre>\n`;
            preservedLines = [];
            inPreserved = false;
        }

        lines.forEach(rawLine => {
            const indent = inCodeBlock ? 0 : rawLine.match(/^(\s*)/)[1].length;
            const line = inCodeBlock ? rawLine.replace(baseIndentRe, '') : rawLine;

            // ---- Fenced code blocks ----------------------------------------
            // Fence detection tolerates leading whitespace so that
            // tab-indented code samples still work.
            const fenceProbe = line.trimStart();
            if (fenceProbe.startsWith('```')) {
                if (inPreserved) flushPreserved();
                if (!inCodeBlock) {
                    closeOpenBlocks();
                    inCodeBlock = true;
                    codeBlockContent = '';
                    codeBlockLang = fenceProbe.substring(3).trim();
                    baseIndentRe = /^/;
                } else {
                    const langClass = codeBlockLang ? ` class="language-${codeBlockLang}"` : '';
                    htmlContent += `<pre class="code-block"><code${langClass}>${escapeHtml(codeBlockContent)}</code></pre>\n`;
                    inCodeBlock = false;
                    codeBlockContent = '';
                    codeBlockLang = '';
                }
                return;
            }

            if (inCodeBlock) {
                if (!codeBlockContent && rawLine.trim()) {
                    const baseIndent = rawLine.match(/^(\s*)/)[1];
                    baseIndentRe = baseIndent ? new RegExp('^' + baseIndent) : /^/;
                }
                codeBlockContent += (codeBlockContent ? '\n' : '') + line;
                return;
            }

            // ---- Tables -----------------------------------------------------
            // Table detection uses the trimmed line so indented tables work,
            // but the row is stored trimmed for cell splitting.
            const tableProbe = line.trimStart();
            if (tableProbe.startsWith('|') && tableProbe.endsWith('|')) {
                if (inPreserved) flushPreserved();
                if (!inTable) { closeOpenBlocks(); inTable = true; }
                tableRows.push(tableProbe);
                return;
            } else if (inTable) {
                flushTable();
            }

            // ---- Collapsibles ----------------------------------------------
            if (line.startsWith('>>>')) {
                if (inPreserved) flushPreserved();
                closeOpenBlocks();
                const title = line.substring(3).trim() || 'Details';
                const slug = uniqueSlug(slugify(title));
                htmlContent += `<details class="collapsible" id="${slug}"><summary>${parseInlineFormatting(title)}</summary>\n`;
                detailsDepth++;
                return;
            }
            if (line === '<<<') {
                if (inPreserved) flushPreserved();
                closeOpenBlocks();
                if (detailsDepth > 0) {
                    htmlContent += '</details>\n';
                    detailsDepth--;
                }
                return;
            }

            // ---- Explicit preserved markers --------------------------------
            if (line.trim() === '::raw::') {
                closeOpenBlocks();
                inPreserved = true;
                preservedLines = [];
                return;
            }
            if (line.trim() === '::prose::') {
                if (inPreserved) flushPreserved();
                return;
            }

            // ---- TOC marker -------------------------------------------------
            if (line.trim() === '::toc::') {
                if (inPreserved) flushPreserved();
                closeOpenBlocks();
                htmlContent += '\x00BREWDOWN_TOC\x00\n';
                return;
            }

            // ---- Headings ---------------------------------------------------
            const headerMatch = line.match(/^(#{1,6})\s+(.+)$/);
            if (headerMatch) {
                if (inPreserved) flushPreserved();
                closeOpenBlocks();
                const level = headerMatch[1].length;
                const headerText = headerMatch[2];
                const id = uniqueSlug(slugify(headerText));
                const inner = parseInlineFormatting(headerText);
                htmlContent += `<h${level} class="header" id="${id}">${inner}</h${level}>\n`;
                if (_tocEntries && level >= 1 && level <= 3) {
                    _tocEntries.push({ level, text: headerText, slug: id });
                }
                return;
            }

            // ---- Blockquotes ------------------------------------------------
            if (line.startsWith('> ') || line === '>') {
                if (inPreserved) flushPreserved();
                const content = line === '>' ? '' : line.substring(2);
                if (!inBlockquote) {
                    htmlContent += '<blockquote class="blockquote">\n';
                    inBlockquote = true;
                }
                if (content) {
                    htmlContent += `<p class="paragraph">${parseInlineFormatting(content)}</p>\n`;
                }
                return;
            }

            // ---- Horizontal rule --------------------------------------------
            if (line.match(/^[-*]{3,}$/)) {
                if (inPreserved) flushPreserved();
                closeOpenBlocks();
                htmlContent += '<hr class="divider">\n';
                return;
            }

            // ---- Blank line -------------------------------------------------
            if (rawLine.trim() === '') {
                if (inBlockquote) {
                    htmlContent += '</blockquote>\n';
                    inBlockquote = false;
                } else if (inPreserved) {
                    // Blank lines inside a preserved run are part of the block.
                    preservedLines.push('');
                } else {
                    htmlContent += '<p class="blank"></p>\n';
                }
                return;
            }

            // ---- Preserved block (whitespace-significant run) ---------------
            if (inPreserved) {
                if (isPreservableLine(rawLine)) {
                    preservedLines.push(rawLine);
                    return;
                }
                // Run ended. Flush and fall through to normal handling.
                flushPreserved();
            }

            if (isPreservableLine(rawLine)) {
                closeOpenBlocks();
                inPreserved = true;
                preservedLines.push(rawLine);
                return;
            }

            // ---- Media-only line (gallery) ---------------------------------
            if (line.match(/^!\[.*?\]\(.*?\)$/)) {
                if (!inGallery) {
                    htmlContent += '<div class="media-gallery">\n';
                    inGallery = true;
                }
                htmlContent += parseInlineFormatting(line) + '\n';
                return;
            }

            // ---- Paragraph --------------------------------------------------
            closeOpenBlocks();
            const rendered = parseInlineFormatting(line);
            const cls = indent > 0 ? 'paragraph indented' : 'paragraph';
            const style = indent > 0 ? ` style="margin-left:${indent}ch"` : '';
            htmlContent += `<p class="${cls}"${style}>${rendered}</p>\n`;
        });

        // Close anything left open
        if (inCodeBlock) {
            const langClass = codeBlockLang ? ` class="language-${codeBlockLang}"` : '';
            htmlContent += `<pre class="code-block"><code${langClass}>${escapeHtml(codeBlockContent)}</code></pre>\n`;
        }
        if (inBlockquote) htmlContent += '</blockquote>\n';
        if (inPreserved) flushPreserved();
        if (inTable) flushTable();
        while (detailsDepth > 0) { htmlContent += '</details>\n'; detailsDepth--; }

        // Inject TOC
        const tocHtml = renderToc(_tocEntries);
        htmlContent = htmlContent.replace(/\x00BREWDOWN_TOC\x00/g, tocHtml);
        _tocEntries = null;
        _usedSlugs = null;

        if (wrapInContainer) {
            return `<div class="${containerClass}">${htmlContent}</div>`;
        }
        return htmlContent;
    }

    // ------------------------------------------------------------------------
    // Hydration — spans → real elements
    // ------------------------------------------------------------------------

    function hydrateSpans(root) {
        // Links
        root.querySelectorAll('span.link').forEach(span => {
            const a = document.createElement('a');
            a.href = span.dataset.href;
            if (span.classList.contains('external') || span.classList.contains('zip')) {
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
            }
            if (span.classList.contains('zip')) a.title = 'Click to save';
            else if (span.classList.contains('external')) a.title = 'Click to follow external link';
            while (span.firstChild) a.appendChild(span.firstChild);
            span.replaceWith(a);
        });

        // Files
        root.querySelectorAll('span.file').forEach(span => {
            const a = document.createElement('a');
            a.href = span.dataset.href;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.title = 'Click to save';
            while (span.firstChild) a.appendChild(span.firstChild);
            span.replaceWith(a);
        });

        // Media
        root.querySelectorAll('span.media').forEach(span => {
            const type = span.dataset.type;
            const src = span.dataset.src;
            const alt = span.dataset.alt || '';
            const a = document.createElement('a');
            a.href = src;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.className = 'media-link';
            a.title = 'Click to open';

            let el;
            if (type === 'image') {
                el = document.createElement('img');
                el.src = src; el.alt = alt;
            } else if (type === 'video') {
                el = document.createElement('video');
                el.src = src; el.controls = true; el.title = alt;
            } else {
                el = document.createElement('audio');
                el.src = src; el.controls = true; el.title = alt;
            }
            a.appendChild(el);
            span.replaceWith(a);
        });

        // Checkboxes
        root.querySelectorAll('span.checkbox').forEach(span => {
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = span.dataset.checked === 'true';
            span.replaceWith(input);
        });
    }

    // ------------------------------------------------------------------------
    // DOM integration
    // ------------------------------------------------------------------------

    function processScriptTags(root) {
        const scope = root || document.querySelector('main') || document;
        const scripts = scope.querySelectorAll('script[data-brewdown]');
        const pending = [];

        scripts.forEach(script => {
            const markdownFile = script.getAttribute('data-brewdown');
            const wrapInContainer = script.hasAttribute('data-wrap-container');
            const containerClass = script.getAttribute('data-container-class') || 'brewdown-container';

            if (markdownFile) {
                pending.push(fetch(markdownFile)
                    .then(response => {
                        if (!response.ok) throw new Error(`Failed to load markdown file: ${markdownFile}`);
                        return response.text();
                    })
                    .then(data => {
                        const htmlContent = brewdown(data, { wrapInContainer, containerClass });
                        const container = document.createElement('div');
                        container.className = 'brewdown-rendered';
                        container.innerHTML = htmlContent;
                        hydrateSpans(container);
                        if (typeof hljs !== 'undefined') {
                            container.querySelectorAll('pre code[class]').forEach(b => hljs.highlightElement(b));
                        }
                        script.parentNode.replaceChild(container, script);
                    })
                    .catch(error => {
                        console.error('Error loading markdown:', error);
                        const errorDiv = document.createElement('div');
                        errorDiv.className = 'brewdown-error';
                        errorDiv.innerHTML = `<p>Error loading content: ${error.message}</p>`;
                        script.parentNode.replaceChild(errorDiv, script);
                    }));
            } else {
                const inlineMarkdown = script.textContent;
                if (inlineMarkdown.trim()) {
                    const htmlContent = brewdown(inlineMarkdown, { wrapInContainer, containerClass });
                    const container = document.createElement('div');
                    container.className = 'brewdown-rendered';
                    container.innerHTML = htmlContent;
                    hydrateSpans(container);
                    script.parentNode.replaceChild(container, script);
                }
            }
        });

        return Promise.all(pending);
    }

    function processBrewdownDivs(root) {
        const scope = root || document.querySelector('main') || document;
        const divs = scope.querySelectorAll('div.brewdown');

        divs.forEach(div => {
            const scripts = [];
            let markdownText = '';

            div.childNodes.forEach(child => {
                if (child.nodeType === Node.TEXT_NODE) {
                    markdownText += child.textContent;
                } else if (child.nodeType === Node.ELEMENT_NODE &&
                           child.tagName === 'SCRIPT' &&
                           child.hasAttribute('data-brewdown')) {
                    scripts.push(child.outerHTML);
                    markdownText += `<brewdown-embed-placeholder data-i="${scripts.length - 1}"></brewdown-embed-placeholder>`;
                } else if (child.nodeType === Node.ELEMENT_NODE) {
                    markdownText += child.outerHTML;
                }
            });

            if (markdownText.trim()) {
                let html = brewdown(markdownText);
                html = html.replace(/<brewdown-embed-placeholder data-i="(\d+)"><\/brewdown-embed-placeholder>/g,
                    (_, i) => scripts[parseInt(i)]);
                div.innerHTML = html;
                hydrateSpans(div);
                div.classList.remove('brewdown');
                div.classList.add('brewdown-rendered');
            }
        });
    }

    function rebuildToc(root) {
        const scope = root || document.querySelector('main');
        if (!scope) return;
        const toc = scope.querySelector('pre.brewdown-toc[data-brewdown-toc]');
        if (!toc) return;

        const entries = [];
        scope.querySelectorAll('.header[id]').forEach(el => {
            if (toc.contains(el)) return;
            const level = parseInt(el.tagName[1]) || 1;
            if (level < 1 || level > 3) return;
            entries.push({ level, text: el.textContent.trim(), slug: el.id });
        });

        const html = renderToc(entries);
        if (html) toc.outerHTML = html;
    }

        // ------------------------------------------------------------------------
    // Brewdown Audio Integration
    // ------------------------------------------------------------------------

    let audioCtx = null;
    let audioQueue = [];
    let activeAudioSource = null;
    let isGeneratingAudio = false;
    let abortAudioGeneration = false;
    let kokoroTts = null;

    async function loadKokoroModule() {
        if (!kokoroTts) {
            try {
                const module = await import("https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/+esm");
                kokoroTts = await module.KokoroTTS.from_pretrained(
                    "onnx-community/Kokoro-82M-v1.0-ONNX",
                    { dtype: "fp32", device: "webgpu" }
                );
            } catch (err) {
                console.error("Failed to load Kokoro:", err);
                throw new Error("Could not load TTS model.");
            }
        }
        return kokoroTts;
    }

        function initAudioPlayer() {
        // Create UI
        const playerUI = document.createElement('div');
        playerUI.id = 'brewdown-audio-player';
        // Hidden by default
        playerUI.style.cssText = `
            position: fixed; bottom: 20px; right: 20px; 
            background: #222; color: #fff; padding: 12px 20px; 
            border-radius: 8px; display: none; align-items: center; gap: 15px;
            box-shadow: 0 4px 20px rgba(0,0,0,0.5); z-index: 9999;
            font-family: sans-serif; font-size: 14px;
            border: 1px solid #444;
        `;

        const statusContainer = document.createElement('div');
        statusContainer.style.cssText = `display: flex; align-items: center; gap: 8px;`;

        const pulseDot = document.createElement('div');
        pulseDot.style.cssText = `
            width: 10px; height: 10px; border-radius: 50%; background: #555;
            transition: background 0.3s ease;
        `;

        const statusText = document.createElement('span');
        statusText.textContent = "Ready to Read";
        statusText.style.cssText = `font-weight: bold; color: #eee;`;

        statusContainer.appendChild(pulseDot);
        statusContainer.appendChild(statusText);

        const stopBtn = document.createElement('button');
        stopBtn.textContent = "⏹ Stop Audio";
        stopBtn.style.cssText = `
            background: #ff4d4d; color: white; border: none; 
            padding: 8px 16px; border-radius: 4px; cursor: pointer;
            font-weight: bold; transition: background 0.2s;
        `;
        stopBtn.onmouseenter = () => stopBtn.style.background = '#ff3333';
        stopBtn.onmouseleave = () => stopBtn.style.background = '#ff4d4d';

        playerUI.appendChild(statusContainer);
        playerUI.appendChild(stopBtn);
        document.body.appendChild(playerUI);

        // Context Menu
        const contextMenu = document.createElement('div');
        contextMenu.id = 'brewdown-context-menu';
        contextMenu.style.cssText = `
            position: absolute; display: none; background: #fff;
            border: 1px solid #ccc; box-shadow: 2px 2px 6px rgba(0,0,0,0.2);
            border-radius: 4px; z-index: 10000; padding: 4px 0;
            font-family: sans-serif; font-size: 14px;
        `;

        const readBtn = document.createElement('div');
        readBtn.textContent = "🔊 Read Selected Text";
        readBtn.style.cssText = `padding: 8px 16px; cursor: pointer; color: #333; font-weight: bold;`;
        readBtn.onmouseenter = () => readBtn.style.background = '#f0f0f0';
        readBtn.onmouseleave = () => readBtn.style.background = 'transparent';

        contextMenu.appendChild(readBtn);
        document.body.appendChild(contextMenu);

        // Helper to update UI state
        function setStatus(text, color) {
            statusText.textContent = text;
            pulseDot.style.background = color;
            if (color !== '#555') {
                pulseDot.style.animation = 'pulse 1.5s infinite';
            } else {
                pulseDot.style.animation = 'none';
            }
        }

        // Helper to hide the player automatically
        function hidePlayerWhenDone() {
            setTimeout(() => {
                if (!isGeneratingAudio && !activeAudioSource) {
                    playerUI.style.display = 'none';
                }
            }, 3000);
        }

        // Close menu on normal click
        document.addEventListener('click', () => contextMenu.style.display = 'none');

        // Handle Right Click
        document.addEventListener('contextmenu', (e) => {
            const selection = window.getSelection().toString().trim();
            if (selection) {
                e.preventDefault();
                contextMenu.style.left = `${e.pageX}px`;
                contextMenu.style.top = `${e.pageY}px`;
                contextMenu.style.display = 'block';
            } else {
                contextMenu.style.display = 'none';
            }
        });

        // Handle Read Click (Using mousedown to prevent document click from hiding it first)
        readBtn.addEventListener('mousedown', (e) => {
            e.preventDefault(); // Stop the click from bubbling to document
            e.stopPropagation();
            
            const selection = window.getSelection().toString().trim();
            if (!selection) return;

            contextMenu.style.display = 'none';
            
            // SHOW THE PLAYER BAR
            playerUI.style.display = 'flex'; 
            setStatus("Added to queue...", "#ffaa00");

            const sentences = selection.match(/[^.!?]+[.!?]+/g) || [selection];
            audioQueue.push(...sentences);

            if (!isGeneratingAudio) {
                processAudioQueue(setStatus, hidePlayerWhenDone);
            }
        });

        // Handle Stop Click
        stopBtn.addEventListener('click', () => {
            if (activeAudioSource) {
                activeAudioSource.onended = null;
                activeAudioSource.stop();
                activeAudioSource = null;
            }
            audioQueue = [];
            abortAudioGeneration = true;
            setStatus("Stopped by user.", "#ff4d4d");
            hidePlayerWhenDone();
        });
        
        // Inject simple pulse animation
        const style = document.createElement('style');
        style.innerHTML = `
            @keyframes pulse {
                0% { box-shadow: 0 0 0 0 rgba(255, 170, 0, 0.7); }
                70% { box-shadow: 0 0 0 6px rgba(255, 170, 0, 0); }
                100% { box-shadow: 0 0 0 0 rgba(255, 170, 0, 0); }
            }
        `;
        document.head.appendChild(style);
    }

    async function processAudioQueue(setStatus, onComplete) {
        try {
            setStatus("Loading Model (WebGPU)...", "#ffaa00");
            const tts = await loadKokoroModule();
            
            if (!audioCtx) {
                audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            }

            isGeneratingAudio = true;
            abortAudioGeneration = false;
            setStatus("Model Ready. Generating...", "#ffaa00");

            const bufferQueue = [];
            let isPlaying = false;
            let currentSentenceIndex = 0;
            const totalSentences = audioQueue.length;

            async function playNext() {
                if (bufferQueue.length === 0) {
                    if (audioQueue.length === 0 && !isGeneratingAudio) {
                        setStatus("Finished.", "#00ff00");
                        isPlaying = false;
                        if (onComplete) onComplete(); // Trigger hide sequence
                    }
                    return;
                }

                isPlaying = true;
                const buffer = bufferQueue.shift();
                activeAudioSource = audioCtx.createBufferSource();
                activeAudioSource.buffer = buffer;
                activeAudioSource.connect(audioCtx.destination);
                
                activeAudioSource.onended = () => playNext();
                activeAudioSource.start(0);
                setStatus("Speaking...", "#00ff00");
            }

            while (audioQueue.length > 0 && !abortAudioGeneration) {
                const sentence = audioQueue.shift();
                if (!sentence.trim()) continue;

                currentSentenceIndex++;
                setStatus(`Generating audio: ${currentSentenceIndex} of ${totalSentences}...`, "#ffaa00");

                try {
                    const audio = await tts.generate(sentence, { voice: "af_heart" });
                    if (abortAudioGeneration) break;
                    
                    const arrayBuffer = await audio.toBlob().arrayBuffer();
                    const buffer = await audioCtx.decodeAudioData(arrayBuffer);
                    
                    bufferQueue.push(buffer);
                    if (!isPlaying) playNext();
                    
                } catch (err) {
                    console.error("Audio generation error:", err);
                }
            }
            isGeneratingAudio = false;
            
            if (bufferQueue.length === 0 && !isPlaying) {
                setStatus("Finished.", "#00ff00");
                if (onComplete) onComplete();
            }

        } catch (err) {
            setStatus("Error loading TTS Model.", "#ff4d4d");
            console.error(err);
            if (onComplete) onComplete();
        }
    }
    // Initialize the audio player immediately when the script loads
    initAudioPlayer();

    function processAll() {
        const root = document.querySelector('main');
        if (!root) return;
        processBrewdownDivs(root);
        const included = processScriptTags(root);
        if (typeof hljs !== 'undefined') {
            root.querySelectorAll('pre code').forEach(b => hljs.highlightElement(b));
        }
        included.then(() => rebuildToc(root));
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', processAll);
    } else {
        processAll();
    }

    return { brewdown, processScriptTags, processBrewdownDivs, rebuildToc, hydrateSpans };
})();