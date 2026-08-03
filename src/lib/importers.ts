import { Prompt } from '../store/types';
import { parseMarkdownToPrompts } from '../store/parseMarkdown';

export interface ImportResult {
    prompts: Prompt[];
    format: 'markdown';
    warnings: string[];
}

export const parseImport = async (file: File, content?: string): Promise<ImportResult> => {
    const name = file.name.toLowerCase();
    if (!name.endsWith('.md') && !name.endsWith('.markdown')) {
        throw new Error('仅支持导入 Markdown 文件（.md 或 .markdown）');
    }

    const text = content ?? await file.text();
    const prompts = parseMarkdownToPrompts(text);
    return {
        prompts,
        format: 'markdown',
        warnings: prompts.length === 0 ? ['未识别到任何 Markdown 标题（需要 # / ## / ### 开头）'] : [],
    };
};
