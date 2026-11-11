import { Prompt, Settings, HotkeyConfig, Tombstone } from './types';
import { apiClient, isApiConfigured } from '../lib/api';

const STORAGE_KEY = 'prompt-sidebar-prompts';
const INITIALIZED_KEY = 'prompt-sidebar-initialized';
const SETTINGS_KEY = 'prompt-sidebar-settings';
const ACTIVE_USER_KEY = 'prompt-sidebar-active-user';
const PROMPTS_DIRTY_KEY = 'prompt-sidebar-prompts-dirty';
const SETTINGS_DIRTY_KEY = 'prompt-sidebar-settings-dirty';
const TOMBSTONES_KEY = 'prompt-sidebar-tombstones';
const LAST_SYNC_KEY = 'prompt-sidebar-last-sync';

// 墓碑保留期：与服务端回收站清理周期一致，超期后即使继续上报服务端也已物理清理
const TOMBSTONE_RETENTION_DAYS = 90;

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
    skippedItems: string[]; // 因超限被跳过的提示词 ID（v2.1 分片同步遗留字段，现恒为空）
    error?: string;
}

// ---- 多端合并工具 ----------------------------------------------------------
// 同步协议：服务端按 id+updatedAt 逐条合并；删除靠显式墓碑列表传播。
// 任何"整库盲推"都会复现 2026-11-11 事故，改动这里前先想清楚三个方向：
// 新增/编辑（updatedAt 新者赢）、删除（墓碑 vs 编辑，时间新者赢）、收敛（采纳服务端合并结果）。

const tsOf = (prompt: Prompt): number => {
    // 旧版本/导入的数据可能缺时间戳：视为最老（0），冲突时让位
    const t = Date.parse(prompt.updatedAt || prompt.createdAt || '');
    return Number.isNaN(t) ? 0 : t;
};

const tsOfValue = (value: string | undefined | null): number => {
    const t = Date.parse(value || '');
    return Number.isNaN(t) ? NaN : t;
};

/**
 * 合并本地与远端提示词库。
 * @param serverTombstones 服务端回收站推导出的墓碑（id → 删除时刻）：
 *   本地行比删除时刻旧 → 已被别端删除，丢弃；比删除时刻新 → 本地未推送的编辑，保留（推送时复活）
 * @param localTombstones 本端删除记录：删除时刻不早于远端行 → 该行保持删除
 */
export const mergePrompts = (
    local: Prompt[],
    remote: Prompt[],
    serverTombstones: Map<string, string> = new Map(),
    localTombstones: Tombstone[] = [],
): Prompt[] => {
    const localTombById = new Map(localTombstones.map((tombstone) => [tombstone.id, tombstone.deletedAt]));
    const byId = new Map<string, Prompt>();
    for (const prompt of remote) byId.set(prompt.id, prompt);
    for (const prompt of local) {
        const localTombTs = tsOfValue(localTombById.get(prompt.id));
        if (!Number.isNaN(localTombTs)) {
            // 本端删过：远端行若更新（别端在删除后又编辑）则采用远端版本，否则维持删除
            const remotePrompt = byId.get(prompt.id);
            if (remotePrompt && tsOf(remotePrompt) > localTombTs) {
                continue; // 保留远端行（已在 byId 中），本端墓碑将随推送被服务端判旧作废
            }
            byId.delete(prompt.id);
            continue;
        }
        const serverTombTs = tsOfValue(serverTombstones.get(prompt.id));
        if (!Number.isNaN(serverTombTs) && tsOf(prompt) <= serverTombTs) {
            continue; // 别端已删除且本行没有更新的修改
        }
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
    private static _promptSaveChain: Promise<Prompt[]> = Promise.resolve([]);
    private static _settingsSaveChain: Promise<void> = Promise.resolve();

    /**
     * 推送本地库到服务端并采纳合并结果。
     * 串行化：并发保存必须按调用顺序推送，否则旧快照可能后到覆盖新数据。
     */
    private static queuePromptSync(prompts: Prompt[]): Promise<Prompt[]> {
        const snapshot = structuredClone(prompts);
        const operation = ChromeStorage._promptSaveChain.then(async () => {
            const tombstones = await ChromeStorage.getTombstones();
            const merged = await apiClient.syncPrompts(snapshot, tombstones);

            // 采纳服务端合并结果（P1-6）：仅在推送期间用户没有再编辑时写回，
            // 否则保留 dirty，下次同步继续合并
            const stored = await chrome.storage.local.get(STORAGE_KEY);
            const storedPrompts = stored[STORAGE_KEY];
            if (Array.isArray(storedPrompts) && canonicalPrompts(storedPrompts) === canonicalPrompts(snapshot)) {
                await ChromeStorage._setLocalPrompts(merged);
                await ChromeStorage.markPromptsClean(merged);
            } else {
                await ChromeStorage.markPromptsClean(snapshot);
            }

            // 编辑赢过删除的墓碑就地作废：服务端把该行保留为活行了
            const liveIds = new Set(merged.map((prompt) => prompt.id));
            await ChromeStorage.pruneTombstones(liveIds);
            await chrome.storage.local.set({ [LAST_SYNC_KEY]: new Date().toISOString() });
            return merged;
        });
        // 失败不阻塞后续保存：链条继续，下一次推送会带着最新数据重试
        ChromeStorage._promptSaveChain = operation.catch(() => [] as Prompt[]);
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

    // ---- 墓碑 ---------------------------------------------------------------

    static async getTombstones(): Promise<Tombstone[]> {
        try {
            const result = await chrome.storage.local.get(TOMBSTONES_KEY);
            const list = result[TOMBSTONES_KEY];
            if (!Array.isArray(list)) return [];
            const cutoff = Date.now() - TOMBSTONE_RETENTION_DAYS * 24 * 60 * 60 * 1000;
            // 顺带清理超期墓碑（服务端回收站同周期清理，再上报也无意义）
            const kept = (list as Tombstone[]).filter((tombstone) => {
                const ts = tsOfValue(tombstone.deletedAt);
                return Number.isNaN(ts) || ts >= cutoff;
            });
            if (kept.length !== list.length) {
                await chrome.storage.local.set({ [TOMBSTONES_KEY]: kept });
            }
            return kept;
        } catch {
            return [];
        }
    }

    /** 记录一次本端删除。必须在下一次 savePrompts（推送）之前完成。 */
    static async recordTombstone(id: string): Promise<void> {
        if (!id) return;
        const tombstones = await ChromeStorage.getTombstones();
        const existing = tombstones.find((tombstone) => tombstone.id === id);
        if (existing) {
            existing.deletedAt = new Date().toISOString();
        } else {
            tombstones.push({ id, deletedAt: new Date().toISOString() });
        }
        await chrome.storage.local.set({ [TOMBSTONES_KEY]: tombstones });
    }

    /** 移除指定 id 的墓碑（服务端已把它们判为存活/物理清理时）。 */
    private static async pruneTombstones(aliveIds: Set<string>): Promise<void> {
        const tombstones = await ChromeStorage.getTombstones();
        const kept = tombstones.filter((tombstone) => !aliveIds.has(tombstone.id));
        if (kept.length !== tombstones.length) {
            await chrome.storage.local.set({ [TOMBSTONES_KEY]: kept });
        }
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
                TOMBSTONES_KEY,
                LAST_SYNC_KEY,
            ]);
        }
        await chrome.storage.local.set({ [ACTIVE_USER_KEY]: userId });
    }

    /**
     * 获取提示词数据。
     * 已登录：远端存活库为准；本地有未推送修改（dirty）时先与远端+双方墓碑合并再推送。
     * 未登录/后端不可用：仅本地兜底（v2.2 起不再使用 chrome.storage.sync 分片）。
     */
    static async getPrompts(): Promise<Prompt[]> {
        try {
            const localResult = await chrome.storage.local.get([STORAGE_KEY, PROMPTS_DIRTY_KEY]);
            const localData = Array.isArray(localResult[STORAGE_KEY]) ? localResult[STORAGE_KEY] : [];

            if (isApiConfigured && await apiClient.getToken()) {
                try {
                    const remotePrompts = await apiClient.listPrompts();

                    if (localResult[PROMPTS_DIRTY_KEY] === true) {
                        // 本地有未同步的修改：绝不直接整库推送。
                        // 拉远端 + 服务端墓碑，按 id+updatedAt（含删除仲裁）合并后再推。
                        const trashEntries = await apiClient.listTrash(500).catch(() => []);
                        const serverTombstones = new Map(
                            trashEntries.map((entry) => [entry.promptId, entry.deletedAt]),
                        );
                        const localTombstones = await ChromeStorage.getTombstones();
                        const merged = mergePrompts(localData, remotePrompts, serverTombstones, localTombstones);
                        await ChromeStorage._setLocalPrompts(merged);
                        // 推送成功后以服务端合并结果为准（即使为空：全部被删也是合法状态）
                        return await ChromeStorage.queuePromptSync(merged);
                    }

                    // 非 dirty：远端存活库整体覆盖本地（墓碑协议下缺席即已被删除，可放心收敛）
                    await ChromeStorage._setLocalPrompts(remotePrompts);
                    await chrome.storage.local.set({ [LAST_SYNC_KEY]: new Date().toISOString() });
                    return remotePrompts;
                } catch {
                    // 后端不可用时回退本地缓存（dirty 标记保留，恢复连接后走合并）
                }
            }

            return localData;
        } catch (error) {
            console.error('[Storage] getPrompts error:', error);
            return [];
        }
    }

    /**
     * 保存提示词数据：本地落盘（标记 dirty）→ 已登录则推送并采纳合并结果。
     */
    static async savePrompts(prompts: Prompt[]): Promise<SyncResult> {
        const result: SyncResult = {
            success: true,
            totalItems: prompts.length,
            totalSize: 0,
            skippedItems: [],
        };

        try {
            // 本地保存（无限制），使用抑制 onChanged 的写入，
            // 避免后续 setPrompts 回调再次写入导致用户修改被覆盖
            await ChromeStorage._setLocalPrompts(prompts, true);

            if (isApiConfigured && await apiClient.getToken()) {
                try {
                    const serverMerged = await ChromeStorage.queuePromptSync(prompts);
                    result.totalItems = serverMerged.length;
                    result.totalSize = JSON.stringify(serverMerged).length;
                    return result;
                } catch (error) {
                    result.success = false;
                    result.error = error instanceof Error ? error.message : '同步到后端失败';
                    return result;
                }
            }

            // 未配置后端：仅本地保存（跨设备同步依赖登录后端）
            result.totalSize = JSON.stringify(prompts).length;
            return result;
        } catch (error) {
            result.success = false;
            result.error = error instanceof Error ? error.message : 'Unknown error';
            return result;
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
     * 获取设置 - 已登录以服务端为准，否则本地（旧版 sync 区域仅作只读兼容）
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

            // 兼容旧版本写入 sync 区域的设置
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

            // 未配置后端：单键写入 sync 区域（设置对象很小，无需分片）
            await chrome.storage.sync.set({ [SETTINGS_KEY]: settings }).catch(() => undefined);
        } catch {
            await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
        }
    }

    /**
     * 清空所有数据
     */
    static async clear(): Promise<void> {
        await Promise.all([
            chrome.storage.local.remove([
                STORAGE_KEY,
                INITIALIZED_KEY,
                SETTINGS_KEY,
                ACTIVE_USER_KEY,
                PROMPTS_DIRTY_KEY,
                SETTINGS_DIRTY_KEY,
                TOMBSTONES_KEY,
                LAST_SYNC_KEY,
            ]),
            // 旧版本残留的 sync 区域数据一并清理
            chrome.storage.sync.remove([STORAGE_KEY, INITIALIZED_KEY, SETTINGS_KEY]),
        ]);
    }

    /**
     * 获取同步状态信息（v2.2 起以后端登录态为口径，不再是 chrome.storage.sync 分片）
     */
    static async getSyncStatus(): Promise<{
        enabled: boolean;
        itemCount: number;
        totalSize: number;
        lastSyncTime: string | null;
    }> {
        try {
            const loggedIn = isApiConfigured && Boolean(await apiClient.getToken());
            const local = await chrome.storage.local.get([STORAGE_KEY, LAST_SYNC_KEY]);
            const prompts = Array.isArray(local[STORAGE_KEY]) ? local[STORAGE_KEY] : [];
            const lastSync = typeof local[LAST_SYNC_KEY] === 'string' ? local[LAST_SYNC_KEY] as string : null;
            return {
                enabled: loggedIn,
                itemCount: prompts.length,
                totalSize: JSON.stringify(prompts).length,
                lastSyncTime: lastSync,
            };
        } catch {
            return { enabled: false, itemCount: 0, totalSize: 0, lastSyncTime: null };
        }
    }

    /**
     * 监听本地存储变化 - 同一浏览器的其他上下文（options/浮球页）写入时刷新
     */
    static onChanged(callback: (changes: { prompts?: Prompt[] }, area: string) => void): () => void {
        const listener = async (changes: { [key: string]: chrome.storage.StorageChange }, areaName: string) => {
            if (areaName !== 'local') return;
            if (!(STORAGE_KEY in changes)) return;

            // 我们自己写入本地时跳过回调，避免把同一份数据再次写入
            if (ChromeStorage._suppressLocalChange) {
                return;
            }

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
