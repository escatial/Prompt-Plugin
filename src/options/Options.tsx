import { useState, useEffect } from 'react';
import { useSettingsStore, usePromptStore } from '../store';
import { useAuthStore } from '../store/authStore';
import { useAdminStore } from '../store/adminStore';
import { AdminPanel } from '../components/AdminPanel';
import { LoginForm } from '../components/LoginForm';
import { HotkeyConfig } from '../store';
import { TrashEntry } from '../store/types';
import { ChromeStorage } from '../store/storage';
import { apiClient, isApiConfigured } from '../lib/api';
import { parseImport } from '../lib/importers';

function Options() {
  const { settings, updateSettings, addToBlacklist, removeFromBlacklist, initialize: initSettings } = useSettingsStore();
  const { prompts, initialize: initPrompts } = usePromptStore();
  const { isAuthenticated, isAdmin, refreshUser } = useAuthStore();
  const { fetchUsers, fetchRequests } = useAdminStore();
  const [activeTab, setActiveTab] = useState<'settings' | 'admin'>('settings');
  const [isRecording, setIsRecording] = useState(false);
  const [tempHotkey, setTempHotkey] = useState<HotkeyConfig | null>(null);
  const [newBlacklistUrl, setNewBlacklistUrl] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [showTrash, setShowTrash] = useState(false);
  const [trashEntries, setTrashEntries] = useState<TrashEntry[]>([]);
  const [trashLoading, setTrashLoading] = useState(false);
  const [trashBusy, setTrashBusy] = useState(false);

  useEffect(() => {
    initSettings();
    initPrompts();
    refreshUser();
  }, [initSettings, initPrompts, refreshUser]);

  useEffect(() => {
    if (isAdmin && activeTab === 'admin') {
      fetchUsers();
      fetchRequests();
    }
  }, [isAdmin, activeTab, fetchUsers, fetchRequests]);

  const handleHotkeyRecord = () => {
    setIsRecording(true);
    setSuccessMessage(null);
    setImportError(null);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isRecording) return;
    e.preventDefault();
    
    if (e.key === 'Escape') {
      setIsRecording(false);
      return;
    }

    const newHotkey: HotkeyConfig = {
      key: e.key.toUpperCase(),
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      shiftKey: e.shiftKey,
      metaKey: e.metaKey,
    };
    
    setTempHotkey(newHotkey);
  };

  const handleHotkeySave = () => {
    if (tempHotkey) {
      updateSettings({ hotkey: tempHotkey });
      setIsRecording(false);
      setSuccessMessage('快捷键已保存');
      setTimeout(() => setSuccessMessage(null), 3000);
    }
  };

  const formatHotkey = (hotkey: HotkeyConfig) => {
    const parts: string[] = [];
    if (hotkey.ctrlKey) parts.push('Ctrl');
    if (hotkey.altKey) parts.push('Alt');
    if (hotkey.shiftKey) parts.push('Shift');
    if (hotkey.metaKey) parts.push('Meta');
    if (hotkey.key) parts.push(hotkey.key);
    return parts.join(' + ');
  };

  const handleAddBlacklist = () => {
    if (newBlacklistUrl.trim()) {
      addToBlacklist(newBlacklistUrl.trim());
      setNewBlacklistUrl('');
    }
  };

  const handleExport = () => {
    const categories = new Map<string, typeof prompts>();
    for (const prompt of prompts) {
      const items = categories.get(prompt.category) || [];
      items.push(prompt);
      categories.set(prompt.category, items);
    }
    const markdown = Array.from(categories.entries())
      .flatMap(([category, items]) => [
        `# ${category}`,
        '',
        ...items.flatMap((prompt) => [`## ${prompt.title}`, '', prompt.content, '']),
      ])
      .join('\n')
      .trimEnd();
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `prompt-sidebar-${new Date().toISOString().split('T')[0]}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setImportError(null);
    setSuccessMessage(null);

    try {
      const result = await parseImport(file);

      if (result.prompts.length === 0) {
        throw new Error('未能从文件中提取到任何提示词');
      }

      // 合并：已存在的按 id 去重，新提示词追加
      const existing = usePromptStore.getState().prompts;
      const existingIds = new Set(existing.map((p) => p.id));
      const merged = [...existing];
      let added = 0;
      for (const prompt of result.prompts) {
        if (!existingIds.has(prompt.id)) {
          merged.push(prompt);
          existingIds.add(prompt.id);
          added++;
        }
      }
      usePromptStore.getState().setPrompts(merged);

      const warnings = result.warnings.length > 0 ? `（${result.warnings.join('；')}）` : '';
      setSuccessMessage(`从 Markdown 文件导入 ${added} 条新提示词${warnings}`);
      setTimeout(() => setSuccessMessage(null), 5000);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : '导入失败');
    }
    e.target.value = '';
  };

  // ---- 回收站（P3-13）-------------------------------------------------------

  const loadTrash = async () => {
    if (!isApiConfigured) return;
    setTrashLoading(true);
    try {
      setTrashEntries(await apiClient.listTrash(200));
    } catch {
      setImportError('回收站加载失败');
    } finally {
      setTrashLoading(false);
    }
  };

  const refreshPromptsFromServer = async () => {
    try {
      const remote = await apiClient.listPrompts();
      usePromptStore.getState().setPrompts(remote);
    } catch {
      // 忽略：下次打开侧边栏会重新拉取
    }
  };

  const handleToggleTrash = () => {
    const next = !showTrash;
    setShowTrash(next);
    if (next && trashEntries.length === 0) loadTrash();
  };

  const handleRestoreTrash = async (ids: number[]) => {
    setTrashBusy(true);
    try {
      await apiClient.restoreTrash(ids);
      await loadTrash();
      await refreshPromptsFromServer();
      setSuccessMessage(ids.length > 0 ? `已恢复 ${ids.length} 条提示词` : '已恢复全部回收站提示词');
      setTimeout(() => setSuccessMessage(null), 3000);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : '恢复失败');
    } finally {
      setTrashBusy(false);
    }
  };

  const handleClearTrash = async () => {
    if (!window.confirm('确定清空回收站？清空后这些提示词将无法再从插件内恢复。')) return;
    setTrashBusy(true);
    try {
      await apiClient.clearTrash();
      await loadTrash();
      setSuccessMessage('回收站已清空');
      setTimeout(() => setSuccessMessage(null), 3000);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : '清空回收站失败');
    } finally {
      setTrashBusy(false);
    }
  };

  // 如果未登录，显示登录页面
  if (!isAuthenticated) {
    return <LoginForm />;
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* 如果是管理员，显示标签页导航 */}
      {isAdmin && (
        <div className="border-b border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
          <div className="max-w-7xl mx-auto px-4">
            <div className="flex gap-4">
              <button
                onClick={() => setActiveTab('settings')}
                className={`py-4 px-2 border-b-2 font-medium text-sm transition-colors ${
                  activeTab === 'settings'
                    ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                    : 'border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400'
                }`}
              >
                设置
              </button>
              <button
                onClick={() => setActiveTab('admin')}
                className={`py-4 px-2 border-b-2 font-medium text-sm transition-colors ${
                  activeTab === 'admin'
                    ? 'border-blue-500 text-blue-600 dark:text-blue-400'
                    : 'border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400'
                }`}
              >
                管理员面板
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 标签页内容 */}
      {activeTab === 'admin' && isAdmin ? (
        <AdminPanel />
      ) : (
        <div className="p-6">
          <div className="max-w-4xl mx-auto">
            <h1 className="text-3xl font-bold mb-8 text-gray-900 dark:text-white">设置</h1>

            {successMessage && (
              <div className="mb-6 p-4 bg-green-100 border border-green-400 text-green-700 rounded">
              {successMessage}
            </div>
            )}

            {importError && (
              <div className="mb-6 p-4 bg-red-100 border border-red-400 text-red-700 rounded">
              {importError}
            </div>
            )}

            <div className="space-y-6">
              <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6">
                <h2 className="text-xl font-semibold mb-4 text-gray-900 dark:text-white">基本设置</h2>
                <div className="space-y-4">
                  <div className="flex items-center">
                    <input
                      type="checkbox"
                      id="enableFloatingBall"
                      checked={settings.enableFloatingBall}
                      onChange={(e) => updateSettings({ enableFloatingBall: e.target.checked })}
                      className="mr-2"
                    />
                    <label htmlFor="enableFloatingBall" className="text-sm text-gray-700 dark:text-gray-300">
                      启用悬浮球
                    </label>
                  </div>

                </div>
              </div>

              <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6">
                <h2 className="text-xl font-semibold mb-4 text-gray-900 dark:text-white">快捷键</h2>
                <div className="space-y-4">
                  <div className="flex items-end gap-4">
                    <div className="flex-1">
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                        唤出侧边栏
                      </label>
                      <div className="relative">
                        <input
                          type="text"
                          value={isRecording ? '录制中...' : formatHotkey(tempHotkey || settings.hotkey)}
                          onKeyDown={handleKeyDown}
                          readOnly
                          className={`w-full px-3 py-2 rounded border ${
                            isRecording ? 'border-red-500 bg-red-50 dark:bg-gray-900 border-gray-700' : 'border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300'
                          }`}
                          onClick={handleHotkeyRecord}
                        />
                      </div>
                      {isRecording && (
                        <p className="text-xs text-red-500 mt-2">
                          按新的快捷键，按 Esc 取消
                        </p>
                      )}
                    </div>
                    {isRecording && tempHotkey && (
                      <div className="flex gap-2">
                        <button
                          onClick={handleHotkeySave}
                          className="px-4 py-2 bg-green-500 text-white rounded hover:bg-green-600">
                          保存
                        </button>
                        <button
                          onClick={() => {
                            setIsRecording(false);
                            setTempHotkey(null);
                          }}
                          className="px-4 py-2 bg-gray-300 dark:bg-gray-600 text-gray-700 dark:text-gray-300 rounded">
                          取消
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6">
                <h2 className="text-xl font-semibold mb-4 text-gray-900 dark:text-white">黑名单网站</h2>
                <div className="space-y-4">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newBlacklistUrl}
                      onChange={(e) => setNewBlacklistUrl(e.target.value)}
                      placeholder="输入网站 URL"
                      className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-600 rounded text-gray-900 dark:text-white bg-white dark:bg-gray-800"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleAddBlacklist();
                      }}
                    />
                    <button
                      onClick={handleAddBlacklist}
                      className="px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600"
                    >
                      添加
                    </button>
                  </div>
                  <div className="space-y-2">
                    {settings.blacklist.length === 0 ? (
                      <p className="text-gray-500 dark:text-gray-400 text-sm">暂无黑名单网站</p>
                    ) : (
                      settings.blacklist.map((url, index) => (
                        <div
                          key={index}
                          className="flex items-center justify-between p-2 bg-gray-100 dark:bg-gray-700 rounded"
                        >
                          <span className="text-sm text-gray-700 dark:text-gray-300">{url}</span>
                          <button
                            onClick={() => removeFromBlacklist(url)}
                            className="text-red-500 hover:text-red-700 text-sm"
                          >
                            删除
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              <div className="bg-white dark:bg-gray-800 rounded-lg shadow p-6">
                <h2 className="text-xl font-semibold mb-4 text-gray-900 dark:text-white">数据管理</h2>
                <div className="space-y-4">
                  <div className="flex gap-3">
                    <button
                      onClick={handleExport}
                      className="px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600">
                      导出 Markdown
                    </button>
                    <label className="px-4 py-2 bg-green-500 text-white rounded cursor-pointer hover:bg-green-600">
                      导入 Markdown
                      <input
                        type="file"
                        accept=".md,.markdown,text/markdown"
                        onChange={handleImport}
                        className="hidden"
                      />
                    </label>
                    <button
                      onClick={async () => {
                        try {
                          const result = await ChromeStorage.savePrompts(prompts);
                          if (result.success) {
                            setSuccessMessage(`已立即同步到服务器，共 ${prompts.length} 条`);
                          } else {
                            setImportError(result.error || '同步到服务器失败');
                          }
                          setTimeout(() => {
                            setSuccessMessage(null);
                            setImportError(null);
                          }, 4000);
                        } catch (error) {
                          setImportError(error instanceof Error ? error.message : '同步到服务器失败');
                          setTimeout(() => setImportError(null), 4000);
                        }
                      }}
                      className="px-4 py-2 bg-indigo-500 text-white rounded hover:bg-indigo-600">
                      立即同步到服务器
                    </button>
                    {isApiConfigured && (
                      <button
                        onClick={handleToggleTrash}
                        className="px-4 py-2 bg-gray-500 text-white rounded hover:bg-gray-600">
                        {showTrash ? '收起回收站' : '回收站'}
                      </button>
                    )}
                  </div>

                  {showTrash && (
                    <div className="border border-gray-200 dark:border-gray-700 rounded p-4">
                      <div className="flex items-center justify-between mb-3">
                        <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">
                          回收站（被同步或删除丢弃的提示词，保留 90 天）
                        </h3>
                        <div className="flex gap-2">
                          <button
                            onClick={() => handleRestoreTrash([])}
                            disabled={trashBusy || trashEntries.length === 0}
                            className="px-3 py-1 text-xs bg-green-500 text-white rounded hover:bg-green-600 disabled:opacity-50">
                            全部恢复
                          </button>
                          <button
                            onClick={handleClearTrash}
                            disabled={trashBusy || trashEntries.length === 0}
                            className="px-3 py-1 text-xs bg-red-500 text-white rounded hover:bg-red-600 disabled:opacity-50">
                            清空
                          </button>
                        </div>
                      </div>
                      {trashLoading ? (
                        <p className="text-sm text-gray-500 dark:text-gray-400">加载中...</p>
                      ) : trashEntries.length === 0 ? (
                        <p className="text-sm text-gray-500 dark:text-gray-400">回收站是空的</p>
                      ) : (
                        <div className="space-y-2 max-h-72 overflow-y-auto">
                          {trashEntries.map((entry) => (
                            <div
                              key={entry.id}
                              className="flex items-center justify-between p-2 bg-gray-100 dark:bg-gray-700 rounded"
                            >
                              <div className="min-w-0 mr-3">
                                <p className="text-sm text-gray-700 dark:text-gray-300 truncate">{entry.title}</p>
                                <p className="text-xs text-gray-400">
                                  删除于 {new Date(entry.deletedAt).toLocaleString()}
                                  {entry.deleteReason === 'retention' ? '（保留期转存）' : ''}
                                </p>
                              </div>
                              <button
                                onClick={() => handleRestoreTrash([entry.id])}
                                disabled={trashBusy}
                                className="px-3 py-1 text-xs bg-blue-500 text-white rounded hover:bg-blue-600 disabled:opacity-50 whitespace-nowrap">
                                恢复
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default Options;
