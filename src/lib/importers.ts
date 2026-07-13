import { Prompt } from '../store/types';
import { parseMarkdownToPrompts } from '../store/parseMarkdown';

export type ImportFormat = 'json' | 'markdown' | 'csv' | 'word' | 'unknown';

export interface ImportResult {
    prompts: Prompt[];
    settings?: Record<string, unknown>;
    format: ImportFormat;
    warnings: string[];
}

const generateId = (): string => {
    return Date.now().toString(36) + Math.random().toString(36).substr(2);
};

const nowIso = (): string => new Date().toISOString();

export const detectFormat = (fileName: string, content: string): ImportFormat => {
    const lower = fileName.toLowerCase();

    if (lower.endsWith('.docx')) return 'word';
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
    if (lower.endsWith('.csv')) return 'csv';
    if (lower.endsWith('.json')) return 'json';

    // 内容嗅探
    const head = content.trimStart().slice(0, 200);
    if (head.startsWith('{') || head.startsWith('[')) {
        return 'json';
    }
    if (/^#{1,6}\s/m.test(content)) {
        return 'markdown';
    }
    if (/^[\u4e00-\u9fa5]*(title|标题|content|内容)/m.test(head)) {
        return 'csv';
    }
    return 'unknown';
};

const parseJsonImport = (content: string): ImportResult => {
    const warnings: string[] = [];
    const parsed = JSON.parse(content);

    if (Array.isArray(parsed)) {
        return {
            prompts: parsed.map((item) => normalizePrompt(item)),
            format: 'json',
            warnings,
        };
    }

    if (parsed && typeof parsed === 'object') {
        const prompts = Array.isArray(parsed.prompts) ? parsed.prompts.map(normalizePrompt) : [];
        return {
            prompts,
            settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : undefined,
            format: 'json',
            warnings,
        };
    }

    throw new Error('JSON 内容既不是数组，也不是包含 prompts 字段的对象');
};

const parseMarkdownImport = (content: string): ImportResult => {
    const prompts = parseMarkdownToPrompts(content);
    return {
        prompts,
        format: 'markdown',
        warnings: prompts.length === 0 ? ['未识别到任何 Markdown 标题（需要 # / ## / ### 开头）'] : [],
    };
};

// 简单 CSV 解析：支持带引号的字段，引号内允许换行和转义引号
const parseCsvText = (content: string): string[][] => {
    const rows: string[][] = [];
    let row: string[] = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < content.length; i++) {
        const ch = content[i];

        if (inQuotes) {
            if (ch === '"') {
                if (content[i + 1] === '"') {
                    field += '"';
                    i++;
                } else {
                    inQuotes = false;
                }
            } else {
                field += ch;
            }
            continue;
        }

        if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            row.push(field);
            field = '';
        } else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && content[i + 1] === '\n') i++;
            row.push(field);
            field = '';
            if (row.some((c) => c.length > 0)) rows.push(row);
            row = [];
        } else {
            field += ch;
        }
    }

    if (field.length > 0 || row.length > 0) {
        row.push(field);
        if (row.some((c) => c.length > 0)) rows.push(row);
    }

    return rows;
};

const parseCsvImport = (content: string): ImportResult => {
    const warnings: string[] = [];
    const rows = parseCsvText(content);
    if (rows.length === 0) {
        return { prompts: [], format: 'csv', warnings: ['CSV 内容为空'] };
    }

    const header = rows[0].map((c) => c.trim().toLowerCase());
    const idxTitle = header.findIndex((h) => ['title', '标题', 'name', '名称'].includes(h));
    const idxContent = header.findIndex((h) => ['content', '内容', 'prompt', 'body'].includes(h));
    const idxCategory = header.findIndex((h) => ['category', '分类'].includes(h));
    const idxTags = header.findIndex((h) => ['tags', '标签'].includes(h));

    if (idxTitle === -1 || idxContent === -1) {
        throw new Error('CSV 必须包含 title 和 content 列（或中文 "标题"/"内容"）');
    }

    const prompts: Prompt[] = [];
    for (let i = 1; i < rows.length; i++) {
        const row = rows[i];
        const title = (row[idxTitle] || '').trim();
        const text = (row[idxContent] || '').trim();
        if (!title && !text) continue;

        const category = idxCategory >= 0 ? (row[idxCategory] || '未分类').trim() || '未分类' : '未分类';
        const tags = idxTags >= 0
            ? (row[idxTags] || '').split(/[,，;；\s]+/).filter(Boolean)
            : [];

        prompts.push({
            id: generateId(),
            title: title || '未命名提示词',
            content: text,
            category,
            tags,
            isFavorite: false,
            createdAt: nowIso(),
            updatedAt: nowIso(),
        });
    }

    return { prompts, format: 'csv', warnings };
};

const normalizePrompt = (item: any): Prompt => {
    if (!item || typeof item !== 'object') {
        throw new Error('提示词格式无效');
    }
    return {
        id: typeof item.id === 'string' && item.id.length > 0 ? item.id : generateId(),
        title: String(item.title || item.名称 || '未命名提示词').trim() || '未命名提示词',
        content: String(item.content || item.内容 || '').trim(),
        category: String(item.category || item.分类 || '未分类').trim() || '未分类',
        tags: Array.isArray(item.tags)
            ? item.tags.map((t: unknown) => String(t).trim()).filter(Boolean)
            : typeof item.tags === 'string'
            ? item.tags.split(/[,，;；\s]+/).filter(Boolean)
            : [],
        isFavorite: Boolean(item.isFavorite ?? item.favorite ?? false),
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : nowIso(),
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : nowIso(),
    };
};

// ----------------- Word (.docx) 解析 -----------------
// .docx 实质是一个 ZIP 包，里面包含 word/document.xml
// 我们用 fetch + JSZip 解压。如果浏览器不支持 JSZip，则提示用户。

interface DocxParagraph {
    text: string;
    styleId?: string;
}

const loadJsZip = async (): Promise<any> => {
    if (typeof (window as any).JSZip !== 'undefined') {
        return (window as any).JSZip;
    }
    // 动态 import
    const mod: any = await import('jszip');
    return mod.default || mod;
};

const extractDocxParagraphs = async (arrayBuffer: ArrayBuffer): Promise<DocxParagraph[]> => {
    const JSZip = await loadJsZip();
    const zip = await JSZip.loadAsync(arrayBuffer);

    const documentEntry = zip.file('word/document.xml');
    if (!documentEntry) {
        throw new Error('无效的 .docx 文件：缺少 word/document.xml');
    }

    const xmlText = await documentEntry.async('string');
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, 'application/xml');
    const paragraphs = Array.from(xmlDoc.getElementsByTagName('w:p'));

    const result: DocxParagraph[] = [];
    for (const p of paragraphs) {
        // 段落样式：Heading1 / Heading2 / Heading3 ...
        const styleEl = p.getElementsByTagName('w:pStyle')[0];
        const styleId = styleEl?.getAttribute('w:val') || undefined;

        const textNodes = p.getElementsByTagName('w:t');
        let text = '';
        for (const t of Array.from(textNodes)) {
            text += t.textContent || '';
        }

        if (text.trim() || styleId) {
            result.push({ text: text.trim(), styleId });
        }
    }
    return result;
};

const docxParagraphsToPrompts = (paragraphs: DocxParagraph[]): Prompt[] => {
    const prompts: Prompt[] = [];
    let currentMainCategory = '通用';
    let currentSubCategory = '';
    let currentContent: string[] = [];

    const save = () => {
        if (currentContent.length > 0 && currentSubCategory) {
            prompts.push({
                id: generateId(),
                title: currentSubCategory,
                content: currentContent.join('\n').trim(),
                category: currentMainCategory || '未分类',
                tags: [],
                isFavorite: false,
                createdAt: nowIso(),
                updatedAt: nowIso(),
            });
        }
        currentContent = [];
    };

    for (const p of paragraphs) {
        const style = (p.styleId || '').toLowerCase();
        const text = p.text;

        if (style.startsWith('heading1') || style === 'title') {
            save();
            currentMainCategory = text || '通用';
            currentSubCategory = '';
        } else if (style.startsWith('heading2') || style.startsWith('heading3') || style === 'subtitle') {
            save();
            currentSubCategory = text;
        } else if (text) {
            if (!currentSubCategory) currentSubCategory = '未命名提示词';
            currentContent.push(text);
        }
    }
    save();

    // 兜底：如果没有任何标题分段但有内容，则整篇作为一个提示词
    if (prompts.length === 0) {
        const allText = paragraphs.map((p) => p.text).filter(Boolean).join('\n\n').trim();
        if (allText) {
            prompts.push({
                id: generateId(),
                title: '导入的文档',
                content: allText,
                category: '导入',
                tags: [],
                isFavorite: false,
                createdAt: nowIso(),
                updatedAt: nowIso(),
            });
        }
    }
    return prompts;
};

const parseWordImport = async (file: File): Promise<ImportResult> => {
    const buffer = await file.arrayBuffer();
    const paragraphs = await extractDocxParagraphs(buffer);
    const prompts = docxParagraphsToPrompts(paragraphs);
    return {
        prompts,
        format: 'word',
        warnings: prompts.length === 0 ? ['未从 Word 文档中识别到任何内容'] : [],
    };
};

// ----------------- 入口 -----------------

export const parseImport = async (file: File, content?: string): Promise<ImportResult> => {
    const name = file.name.toLowerCase();

    if (name.endsWith('.docx')) {
        return parseWordImport(file);
    }

    const text = content ?? (await file.text());
    const format = detectFormat(file.name, text);

    switch (format) {
        case 'json':
            return parseJsonImport(text);
        case 'markdown':
            return parseMarkdownImport(text);
        case 'csv':
            return parseCsvImport(text);
        default:
            throw new Error(`无法识别文件格式：${file.name}`);
    }
};