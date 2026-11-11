import { Prompt, Settings, HotkeyConfig } from './types';
import { apiClient, isApiConfigured } from '../lib/api';

const STORAGE_KEY = 'prompt-sidebar-prompts';
const INITIALIZED_KEY = 'prompt-sidebar-initialized';
const SETTINGS_KEY = 'prompt-sidebar-settings';
const SYNC_META_KEY = 'prompt-sidebar-sync-meta';
const ACTIVE_USER_KEY = 'prompt-sidebar-active-user';
const PROMPTS_DIRTY_KEY = 'prompt-sidebar-prompts-dirty';
const SETTINGS_DIRTY_KEY = 'prompt-sidebar-settings-dirty';

// 同步配额限制：单条 8KB，总量 100KB，最多 512 条
const SYNC_MAX_ITEM_SIZE = 6 * 1024; // 留 2KB 余量
const SYNC_MAX_TOTAL_SIZE = 90 * 1024; // 留 10KB 余量
const SYNC_MAX_ITEMS = 480; // 留 32 条余量

export const DEFAULT_HOTKEY: HotkeyConfig = {
    key: 'P',
    altKey: true,
    ctrlKey: false,
    shiftKey: true,
    metaKey: false,
};

export const DEFAULT_SETTINGS: Settings = {
    theme: 'system',
    sidebarBehavior: 'fixed',
    hotkey: DEFAULT_HOTKEY,
    blacklist: [],
    enableFloatingBall: true,
    enableSync: true,
};

export interface SyncResult {
    success: boolean;
    totalItems: number;
    totalSize: number;
    skippedItems: string[]; // 因超限被跳过的提示词 ID
    error?: string;
}

const isQuotaExceededError = (error: unknown): boolean => {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('QuotaBytesPerItem quota exceeded') ||
        message.includes('MAX_ITEMS') ||
        message.includes('QUOTA_BYTES') ||
        message.includes('MAX_WRITE_OPERATIONS');
};

// ---- 多端合并工具 ----------------------------------------------------------
// 同步是整库替换（后端删全建全），本地"未推送修改"如果直接整库推上去，
// 会把服务器上其他设备的新改动冲掉（2026-11-11 事故）。
// dirty 时必须先拉远端、按 id+updatedAt 合并，再推合并结果。

const tsOf = (prompt: Prompt): number => {
    // 旧版本/导入的数据可能缺时间戳：视为最老（0），冲突时让位
    const t = Date.parse(prompt.updatedAt || prompt.createdAt || '');
    return Number.isNaN(t) ? 0 : t;
};

export const mergePrompts = (local: Prompt[], remote: Prompt[]): Prompt[] => {
    const byId = new Map<string, Prompt>();
    for (const prompt of remote) byId.set(prompt.id, prompt);
    for (const prompt of local) {
        const remotePrompt = byId.get(prompt.id);
        // 同 id 取 updatedAt 新者；时间相同取远端（向服务器收敛）
        if (!remotePrompt || tsOf(prompt) > tsOf(remotePrompt)) {
            byId.set(prompt.id, prompt);
        }
    }
    return Array.from(byId.values());
};

// 键序无关的规范化序列化，用于 markPromptsClean 的相等判断——
// 直接 JSON.stringify 会因对象键序不同而永远"不相等"
const canonicalPrompt = (prompt: Prompt): string => {
    const source = prompt as unknown as Record<string, unknown>;
    const ordered: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
        ordered[key] = key === 'tags' && Array.isArray(source[key])
            ? [...(source[key] as unknown[])].sort()
            : source[key];
    }
    return JSON.stringify(ordered);
};

const canonicalPrompts = (prompts: Prompt[]): string =>
    prompts.map(canonicalPrompt).sort().join('|');

// 递归按键序规范化的序列化，供设置对象的相等判断使用
const canonicalValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonicalValue);
    if (value && typeof value === 'object') {
        const source = value as Record<string, unknown>;
        const ordered: Record<string, unknown> = {};
        for (const key of Object.keys(source).sort()) {
            ordered[key] = canonicalValue(source[key]);
        }
        return ordered;
    }
    return value;
};

const canonicalJson = (value: unknown): string => JSON.stringify(canonicalValue(value));

export class ChromeStorage {
    private static _promptSaveChain: Promise<void> = Promise.resolve();
    private static _settingsSaveChain: Promise<void> = Promise.resolve();

    private static queuePromptSync(prompts: Prompt[]): Promise<void> {
        const snapshot = structuredClone(prompts);
        const operation = ChromeStorage._promptSaveChain.then(async () => {
            await apiClient.syncPrompts(snapshot);
        });
        ChromeStorage._promptSaveChain = operation.catch(() => undefined);
        return operation;
    }

    private static queueSettingsSync(settings: Settings): Promise<void> {
        const snapshot = structuredClone(settings);
        const operation = ChromeStorage._settingsSaveChain.then(async () => {
            await apiClient.updateSettings(snapshot);
        });
        ChromeStorage._settingsSaveChain = operation.catch(() => undefined);
        return operation;
    }

    static async activateUser(userId: string): Promise<void> {
        const result = await chrome.storage.local.get(ACTIVE_USER_KEY);
        const activeUserId = result[ACTIVE_USER_KEY];
        if (activeUserId && activeUserId !== userId) {
            await chrome.storage.local.remove([
                STORAGE_KEY,
                INITIALIZED_KEY,
                SETTINGS_KEY,
                PROMPTS_DIRTY_KEY,
                SETTINGS_DIRTY_KEY,
            ]);
        }
        await chrome.storage.local.set({ [ACTIVE_USER_KEY]: userId });
    }

    /**
     * 获取提示词数据
     * 读取策略：
     * 1. 优先从本地读取（最完整的数据）
     * 2. 如果本地为空但 sync 有数据，从 sync 拉取
     */
    static async getPrompts(): Promise<Prompt[]> {
        try {
            // 先读本地（无论登录与否都要读，作为兜底）
            const localResult = await chrome.storage.local.get([STORAGE_KEY, INITIALIZED_KEY, PROMPTS_DIRTY_KEY]);
            const localData = Array.isArray(localResult[STORAGE_KEY]) ? localResult[STORAGE_KEY] : [];

            if (isApiConfigured && await apiClient.getToken()) {
                try {
                    if (localResult[PROMPTS_DIRTY_KEY] === true) {
                        // 本地有未同步的修改：绝不直接整库推送——
                        // 那会把服务器上其他设备已同步的新改动整库冲掉。
                        // 先拉远端，按 id+updatedAt 合并两边的修改，再推合并结果。
                        const remotePrompts = await apiClient.listPrompts();
                        const merged = mergePrompts(localData, remotePrompts);
                        await ChromeStorage._setLocalPrompts(merged);
                        await ChromeStorage.queuePromptSync(merged);
                        await ChromeStorage.markPromptsClean(merged);
                        return merged;
                    }
                    const remotePrompts = await apiClient.listPrompts();

                    // 非 dirty（本地无未同步修改）：远端整库覆盖本地，删除也能正常传播。
                    // 并发窗口（本地刚编辑、savePrompts 的推送还在 in-flight）由
                    // savePrompts 侧的 dirty 标记保护，不会走到这里丢数据。
                    await ChromeStorage._setLocalPrompts(remotePrompts);
                    return remotePrompts;
                } catch {
                    // 后端不可用时回退本地缓存（dirty 标记保留，恢复连接后走合并）
                }
            }

            // 未登录或后端不可用，优先返回本地
            if (localData.length > 0) {
                return localData;
            }

            // 本地为空，尝试从 sync 区域拉取
            const syncPrompts = await this.getPromptsFromSync();
            if (syncPrompts.length > 0) {
                // 同步到本地（避免下次再走 sync 拉取）
                await chrome.storage.local.set({ [STORAGE_KEY]: syncPrompts });
                return syncPrompts;
            }

            return localData;
        } catch (error) {
            console.error('[Storage] getPrompts error:', error);
            return [];
        }
    }

    /**
     * 从 sync 区域分片读取数据
     */
    private static async getPromptsFromSync(): Promise<Prompt[]> {
        try {
            // 读取分片元数据
            const metaResult = await chrome.storage.sync.get(SYNC_META_KEY);
            const meta = metaResult[SYNC_META_KEY] as { totalShards: number; updatedAt: string } | undefined;

            if (!meta || meta.totalShards === 0) {
                // 兼容老版本：尝试读取单条数据
                const directResult = await chrome.storage.sync.get(STORAGE_KEY);
                const direct = directResult[STORAGE_KEY];
                if (Array.isArray(direct)) {
                    return direct;
                }
                return [];
            }

            // 读取所有分片
            const shardKeys: string[] = [];
            for (let i = 0; i < meta.totalShards; i++) {
                shardKeys.push(`${STORAGE_KEY}_shard_${i}`);
            }

            const shardResult = await chrome.storage.sync.get(shardKeys);
            const prompts: Prompt[] = [];

            for (let i = 0; i < meta.totalShards; i++) {
                const shardData = shardResult[`${STORAGE_KEY}_shard_${i}`];
                if (Array.isArray(shardData)) {
                    prompts.push(...shardData);
                }
            }

            return prompts;
        } catch (error) {
            console.error('[Storage] getPromptsFromSync error:', error);
            return [];
        }
    }

    /**
     * 保存提示词数据
     * 写入策略：
     * 1. 本地存储保存完整数据
     * 2. 同步存储自动分片，并跳过超限项目
     */
    static async savePrompts(prompts: Prompt[]): Promise<SyncResult> {
        const result: SyncResult = {
            success: true,
            totalItems: prompts.length,
            totalSize: 0,
            skippedItems: [],
        };

        try {
            // 1. 本地保存（无限制），使用抑制 onChanged 的写入，
            //    避免后续 setPrompts 回调再次写入导致用户修改被覆盖
            await ChromeStorage._setLocalPrompts(prompts, true);

            if (isApiConfigured && await apiClient.getToken()) {
                try {
                    // 关键修复：不要用 remotePrompts 再次覆盖本地。
                    // 原因：
                    // 1. 同步是"全删全建"，remotePrompts 与刚发出的 prompts 内容一致
                    // 2. 再次 set 会触发 chrome.storage.onChanged，触发 setPrompts 的回调，
                    //    而 setPrompts 内部又调 savePrompts，进入死循环
                    // 3. 如果 syncPrompts 期间有并发，remotePrompts 可能比本地旧
                    await ChromeStorage.queuePromptSync(prompts);
                    await ChromeStorage.markPromptsClean(prompts);
                    result.totalSize = JSON.stringify(prompts).length;
                    return result;
                } catch (error) {
                    result.success = false;
                    result.error = error instanceof Error ? error.message : '同步到后端失败';
                    return result;
                }
            }

            const settings = await this.getSettings();
            if (!settings.enableSync) {
                return result;
            }

            // 2. 同步保存（分片 + 跳过超限项）
            const syncResult = await this.savePromptsToSync(prompts);
            result.success = syncResult.success;
            result.totalSize = syncResult.totalSize;
            result.skippedItems = syncResult.skippedItems;
            result.error = syncResult.error;

            if (!syncResult.success) {
                await this.disableSyncFallback(syncResult.error);
            }

            return result;
        } catch (error) {
            result.success = false;
            result.error = error instanceof Error ? error.message : 'Unknown error';
            return result;
        }
    }

    /**
     * 分片保存到 sync 区域
     */
    private static async savePromptsToSync(prompts: Prompt[]): Promise<SyncResult> {
        const result: SyncResult = {
            success: true,
            totalItems: prompts.length,
            totalSize: 0,
            skippedItems: [],
        };

        try {
            const oldMeta = await chrome.storage.sync.get(SYNC_META_KEY);
            const oldMetaData = oldMeta[SYNC_META_KEY] as { totalShards: number } | undefined;

            // 分片策略：按大小分片（每片不超过 6KB）
            const shards: Prompt[][] = [[]];
            let currentShardSize = 0;
            const SHARD_OVERHEAD = 200; // JSON 包装 + key 开销估算

            for (const prompt of prompts) {
                const promptSize = JSON.stringify(prompt).length + SHARD_OVERHEAD;

                // 单条超限，跳过
                if (promptSize > SYNC_MAX_ITEM_SIZE) {
                    result.skippedItems.push(prompt.id);
                    continue;
                }

                // 当前分片加上这条会超限，开启新分片
                if (currentShardSize + promptSize > SYNC_MAX_ITEM_SIZE) {
                    shards.push([]);
                    currentShardSize = 0;
                }

                shards[shards.length - 1].push(prompt);
                currentShardSize += promptSize;
                result.totalSize += promptSize;
            }

            // 检查总大小和分片数
            if (result.totalSize > SYNC_MAX_TOTAL_SIZE) {
                result.success = false;
                result.error = `同步数据总大小超限（${result.totalSize} > ${SYNC_MAX_TOTAL_SIZE}）`;
                return result;
            }

            if (shards.length > SYNC_MAX_ITEMS) {
                result.success = false;
                result.error = `同步分片数超限（${shards.length} > ${SYNC_MAX_ITEMS}）`;
                return result;
            }

            // 写入所有分片
            const shardData: Record<string, Prompt[]> = {};
            shards.forEach((shard, index) => {
                shardData[`${STORAGE_KEY}_shard_${index}`] = shard;
            });

            // 分批写入（每批最多 20 个分片）
            const BATCH_SIZE = 20;
            for (let i = 0; i < shards.length; i += BATCH_SIZE) {
                const batch: Record<string, Prompt[]> = {};
                const end = Math.min(i + BATCH_SIZE, shards.length);
                for (let j = i; j < end; j++) {
                    batch[`${STORAGE_KEY}_shard_${j}`] = shards[j];
                }
                await chrome.storage.sync.set(batch);
            }

            // 写入元数据
            await chrome.storage.sync.set({
                [SYNC_META_KEY]: {
                    totalShards: shards.length,
                    updatedAt: new Date().toISOString(),
                },
            });

            if (oldMetaData && oldMetaData.totalShards > shards.length) {
                const oldKeys: string[] = [];
                for (let i = shards.length; i < oldMetaData.totalShards; i++) {
                    oldKeys.push(`${STORAGE_KEY}_shard_${i}`);
                }
                await chrome.storage.sync.remove(oldKeys);
            }
            await chrome.storage.sync.remove([STORAGE_KEY]);

            // 同步初始化标记
            await chrome.storage.sync.set({ [INITIALIZED_KEY]: true });

            return result;
        } catch (error) {
            result.success = false;
            result.error = error instanceof Error ? error.message : 'Sync save failed';
            if (!isQuotaExceededError(error)) {
                console.warn('[Storage] savePromptsToSync unexpected error:', error);
            }
            return result;
        }
    }

    private static async disableSyncFallback(reason?: string): Promise<void> {
        try {
            const settings = await this.getSettings();
            if (!settings.enableSync) {
                return;
            }

            const nextSettings = { ...settings, enableSync: false };
            await chrome.storage.local.set({ [SETTINGS_KEY]: nextSettings });

            try {
                const meta = await chrome.storage.sync.get(SYNC_META_KEY);
                const metaData = meta[SYNC_META_KEY] as { totalShards: number } | undefined;
                const keysToRemove = [STORAGE_KEY, SYNC_META_KEY, INITIALIZED_KEY];

                if (metaData?.totalShards) {
                    for (let i = 0; i < metaData.totalShards; i++) {
                        keysToRemove.push(`${STORAGE_KEY}_shard_${i}`);
                    }
                }

                await chrome.storage.sync.remove(keysToRemove);
            } catch {
                // 清理失败不影响本地降级
            }

            try {
                await chrome.storage.sync.set({ [SETTINGS_KEY]: nextSettings });
            } catch {
                // sync 区域已超限时，保底只写本地即可
            }

            console.warn('[Storage] 已自动关闭跨设备同步，原因：', reason || 'sync 配额超限');
        } catch (error) {
            console.warn('[Storage] disableSyncFallback failed:', error);
        }
    }

    /**
     * 检查是否已初始化
     */
    static async isInitialized(): Promise<boolean> {
        try {
            const [localResult, syncResult] = await Promise.all([
                chrome.storage.local.get(INITIALIZED_KEY),
                chrome.storage.sync.get(INITIALIZED_KEY),
            ]);
            return localResult[INITIALIZED_KEY] === true || syncResult[INITIALIZED_KEY] === true;
        } catch {
            return false;
        }
    }

    /**
     * 设置初始化标记
     */
    static async setInitialized(value: boolean): Promise<void> {
        try {
            await Promise.all([
                chrome.storage.local.set({ [INITIALIZED_KEY]: value }),
                chrome.storage.sync.set({ [INITIALIZED_KEY]: value }),
            ]);
        } catch {
            await chrome.storage.local.set({ [INITIALIZED_KEY]: value });
        }
    }

    /**
     * 获取设置 - 同时检查两个区域
     */
    static async getSettings(): Promise<Settings> {
        try {
            if (isApiConfigured && await apiClient.getToken()) {
                try {
                    const localResult = await chrome.storage.local.get([SETTINGS_KEY, SETTINGS_DIRTY_KEY]);
                    const localSettings = localResult[SETTINGS_KEY] as Settings | undefined;
                    if (localSettings && localResult[SETTINGS_DIRTY_KEY] === true) {
                        await ChromeStorage.queueSettingsSync(localSettings);
                        await ChromeStorage.markSettingsClean(localSettings);
                        return { ...DEFAULT_SETTINGS, ...localSettings };
                    }
                    const remoteSettings = await apiClient.getSettings();
                    await chrome.storage.local.set({ [SETTINGS_KEY]: remoteSettings });
                    return { ...DEFAULT_SETTINGS, ...remoteSettings };
                } catch {
                    // 后端不可用时回退本地缓存
                }
            }

            const [localResult, syncResult] = await Promise.all([
                chrome.storage.local.get(SETTINGS_KEY),
                chrome.storage.sync.get(SETTINGS_KEY),
            ]);

            // 优先使用同步设置
            const data = syncResult[SETTINGS_KEY] || localResult[SETTINGS_KEY];
            return data ? { ...DEFAULT_SETTINGS, ...data } : DEFAULT_SETTINGS;
        } catch {
            return DEFAULT_SETTINGS;
        }
    }

    /**
     * 保存设置
     */
    static async saveSettings(settings: Settings): Promise<void> {
        try {
            await chrome.storage.local.set({ [SETTINGS_KEY]: settings, [SETTINGS_DIRTY_KEY]: true });

            if (isApiConfigured && await apiClient.getToken()) {
                try {
                    await ChromeStorage.queueSettingsSync(settings);
                    await ChromeStorage.markSettingsClean(settings);
                    return;
                } catch {
                    // 后端不可用时继续保留本地设置
                    return;
                }
            }

            await Promise.all([
                chrome.storage.sync.set({ [SETTINGS_KEY]: settings }),
            ]);
        } catch {
            await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
        }
    }

    /**
     * 清空所有数据
     */
    static async clear(): Promise<void> {
        // 清理所有分片
        const meta = await chrome.storage.sync.get(SYNC_META_KEY);
        const metaData = meta[SYNC_META_KEY] as { totalShards: number } | undefined;
        if (metaData && metaData.totalShards > 0) {
            const shardKeys: string[] = [];
            for (let i = 0; i < metaData.totalShards; i++) {
                shardKeys.push(`${STORAGE_KEY}_shard_${i}`);
            }
            await chrome.storage.sync.remove(shardKeys);
        }

        await Promise.all([
            chrome.storage.local.remove([
                STORAGE_KEY,
                INITIALIZED_KEY,
                SETTINGS_KEY,
                SYNC_META_KEY,
                ACTIVE_USER_KEY,
                PROMPTS_DIRTY_KEY,
                SETTINGS_DIRTY_KEY,
            ]),
            chrome.storage.sync.remove([STORAGE_KEY, INITIALIZED_KEY, SETTINGS_KEY, SYNC_META_KEY]),
        ]);
    }

    /**
     * 获取同步状态信息
     */
    static async getSyncStatus(): Promise<{
        enabled: boolean;
        itemCount: number;
        totalSize: number;
        lastSyncTime: string | null;
    }> {
        try {
            const settings = await this.getSettings();
            const meta = await chrome.storage.sync.get(SYNC_META_KEY);
            const metaData = meta[SYNC_META_KEY] as { totalShards: number; updatedAt: string } | undefined;

            // 计算已用空间
            const usage = await chrome.storage.sync.getBytesInUse();

            return {
                enabled: settings.enableSync,
                itemCount: metaData?.totalShards || 0,
                totalSize: usage,
                lastSyncTime: metaData?.updatedAt || null,
            };
        } catch {
            return { enabled: false, itemCount: 0, totalSize: 0, lastSyncTime: null };
        }
    }

    /**
     * 监听存储变化 - 当其他设备同步数据过来时触发
     */
    static onChanged(callback: (changes: { prompts?: Prompt[] }, area: string) => void): () => void {
        const listener = async (changes: { [key: string]: chrome.storage.StorageChange }, areaName: string) => {
            // 监听分片变化
            const shardChanges: string[] = [];
            for (const key of Object.keys(changes)) {
                if (key.startsWith(`${STORAGE_KEY}_shard_`) || key === STORAGE_KEY) {
                    shardChanges.push(key);
                }
            }

            if (areaName === 'sync' && !changes[SYNC_META_KEY]) return;
            if (areaName === 'local' && shardChanges.length === 0) return;

            // 关键修复：如果变化是在 sync 写入过程中产生的，则忽略回调，
            // 避免我们自己写的本地存储变化触发 setPrompts，导致本地未保存的修改被覆盖。
            if (areaName === 'local' && ChromeStorage._suppressLocalChange) {
                return;
            }

            // 重新加载所有分片
            const newPrompts = await this.getPrompts();
            callback({ prompts: newPrompts }, areaName);
        };
        chrome.storage.onChanged.addListener(listener);
        return () => chrome.storage.onChanged.removeListener(listener);
    }

    /**
     * 内部标志：当我们自己写入本地时，跳过 onChanged 回调，
     * 否则会因为 set 写入触发监听，进而把同一份数据再次写入（可能覆盖未保存的修改）。
     */
    private static _suppressLocalChange = false;
    private static async markPromptsClean(prompts: Prompt[]): Promise<void> {
        const result = await chrome.storage.local.get(STORAGE_KEY);
        const stored = result[STORAGE_KEY];
        // 规范化比较（键序无关）：相同内容才清 dirty。
        // 若期间用户又编辑了（本地已变），dirty 保持，下次仍走合并推送。
        if (Array.isArray(stored) && canonicalPrompts(stored) === canonicalPrompts(prompts)) {
            await chrome.storage.local.set({ [PROMPTS_DIRTY_KEY]: false });
        }
    }

    private static async markSettingsClean(settings: Settings): Promise<void> {
        const result = await chrome.storage.local.get(SETTINGS_KEY);
        const stored = result[SETTINGS_KEY];
        if (stored && canonicalJson(stored) === canonicalJson(settings)) {
            await chrome.storage.local.set({ [SETTINGS_DIRTY_KEY]: false });
        }
    }

    static async _setLocalPrompts(prompts: Prompt[], dirty = false): Promise<void> {
        ChromeStorage._suppressLocalChange = true;
        try {
            await chrome.storage.local.set({
                [STORAGE_KEY]: prompts,
                ...(dirty ? { [PROMPTS_DIRTY_KEY]: true } : {}),
            });
        } finally {
            // chrome.storage.onChanged 派发是异步宏任务，microtask 释放得太早，
            // 改用 setTimeout(..., 0) 在当前任务栈结束后才释放标志位。
            setTimeout(() => {
                ChromeStorage._suppressLocalChange = false;
            }, 0);
        }
    }
}
