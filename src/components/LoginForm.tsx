import React, { useState } from 'react';
import { useAuthStore } from '../store/authStore';
import { isApiConfigured } from '../lib/api';

type ViewMode = 'login' | 'request';

const EyeIcon: React.FC<{ open: boolean }> = ({ open }) => (
    <svg
        xmlns="http://www.w3.org/2000/svg"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
    >
        {open ? (
            <>
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z" />
                <circle cx="12" cy="12" r="3" />
            </>
        ) : (
            <>
                <path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-8-11-8a19.5 19.5 0 0 1 5.06-5.94" />
                <path d="M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 8 11 8a19.5 19.5 0 0 1-3.17 4.19" />
                <path d="M14.12 14.12A3 3 0 0 1 9.88 9.88" />
                <line x1="1" y1="1" x2="23" y2="23" />
            </>
        )}
    </svg>
);

export const LoginForm: React.FC = () => {
    const [mode, setMode] = useState<ViewMode>('login');
    const [account, setAccount] = useState('');
    const [password, setPassword] = useState('');
    const [name, setName] = useState('');
    const [reason, setReason] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [success, setSuccess] = useState('');

    const { signIn, signUp, isLoading, error, clearError } = useAuthStore();

    if (!isApiConfigured) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-gray-50 py-12 px-4 sm:px-6 lg:px-8">
                <div className="max-w-md w-full text-center">
                    <h2 className="mt-6 text-2xl font-extrabold text-gray-900">
                        提示词侧边栏
                    </h2>
                    <p className="mt-2 text-sm text-gray-600">当前未配置 Python API</p>
                    <div className="mt-4 p-4 bg-blue-50 border border-blue-200 rounded-lg text-left">
                        <p className="text-sm text-blue-800">
                            未配置后端时，插件会使用本地管理员模式，仅适合单机使用。
                            如果要启用 MySQL 用户体系和跨设备能力，请配置 <code>VITE_API_BASE_URL</code>。
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    const resetTransientState = () => {
        clearError();
        setSuccess('');
    };

    const switchMode = (nextMode: ViewMode) => {
        setMode(nextMode);
        resetTransientState();
    };

    const clearInputs = () => {
        setAccount('');
        setPassword('');
        setName('');
        setReason('');
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        resetTransientState();

        try {
            if (mode === 'login') {
                await signIn(account, password);
                return;
            }

            await signUp(account, password, name, reason);
            setSuccess('申请已提交！请等待管理员审批，审批通过后即可使用该账号和密码登录。');
            clearInputs();
        } catch {
            // 错误已经在 store 中处理
        }
    };

    const inputClass =
        'w-full px-3 py-2 border border-gray-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-500';

    const renderPasswordField = () => (
        <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">密码</label>
            <div className="relative">
                <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={`${inputClass} pr-10`}
                    placeholder="••••••••"
                    minLength={6}
                />
                <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    className="absolute inset-y-0 right-0 px-3 flex items-center text-gray-500 hover:text-gray-700"
                >
                    <EyeIcon open={showPassword} />
                </button>
            </div>
        </div>
    );

    const renderForm = () => {
        if (mode === 'login') {
            return (
                <form onSubmit={handleSubmit} className="space-y-4">
                    <div>
                        <label className="block text-sm font-medium text-gray-700 mb-1">账号</label>
                        <input
                            type="text"
                            required
                            value={account}
                            onChange={(e) => setAccount(e.target.value)}
                            className={inputClass}
                            placeholder="请输入账号"
                            autoComplete="username"
                        />
                    </div>
                    {renderPasswordField()}
                    <button
                        type="submit"
                        disabled={isLoading}
                        className="w-full bg-blue-600 text-white py-2 px-4 rounded-md hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        {isLoading ? '登录中...' : '登录'}
                    </button>
                </form>
            );
        }

        return (
            <form onSubmit={handleSubmit} className="space-y-4">
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">姓名</label>
                    <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className={inputClass}
                        placeholder="您的姓名"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">账号</label>
                    <input
                        type="text"
                        required
                        value={account}
                        onChange={(e) => setAccount(e.target.value)}
                        className={inputClass}
                        placeholder="请输入账号"
                    />
                </div>
                {renderPasswordField()}
                <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">申请理由</label>
                    <textarea
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        className={inputClass}
                        placeholder="请简单描述您使用此插件的目的..."
                        rows={3}
                    />
                </div>
                <button
                    type="submit"
                    disabled={isLoading}
                    className="w-full bg-purple-600 text-white py-2 px-4 rounded-md hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                    {isLoading ? '提交中...' : '提交申请'}
                </button>
            </form>
        );
    };

    return (
        <div className="min-h-screen flex items-center justify-center bg-gray-50 py-12 px-4 sm:px-6 lg:px-8">
            <div className="max-w-md w-full space-y-8">
                <div className="text-center">
                    <h2 className="mt-6 text-3xl font-extrabold text-gray-900">提示词侧边栏</h2>
                    <p className="mt-2 text-sm text-gray-600">Python + MySQL 用户系统</p>
                </div>

                <div className="flex gap-2 justify-center">
                    <button
                        onClick={() => switchMode('login')}
                        className={`px-6 py-2 rounded-md text-sm font-medium transition-colors ${
                            mode === 'login'
                                ? 'bg-blue-600 text-white'
                                : 'text-gray-700 hover:bg-gray-100'
                        }`}
                    >
                        登录
                    </button>
                    <button
                        onClick={() => switchMode('request')}
                        className={`px-6 py-2 rounded-md text-sm font-medium transition-colors ${
                            mode === 'request'
                                ? 'bg-purple-600 text-white'
                                : 'text-gray-700 hover:bg-gray-100'
                        }`}
                    >
                        申请使用
                    </button>
                </div>

                <div className="mt-8 bg-white py-8 px-4 shadow sm:rounded-lg sm:px-10">
                    {error && (
                        <div className="mb-4 p-3 bg-red-100 border border-red-400 text-red-700 rounded">
                            {error}
                        </div>
                    )}
                    {success && (
                        <div className="mb-4 p-3 bg-green-100 border border-green-400 text-green-700 rounded">
                            {success}
                        </div>
                    )}
                    {renderForm()}
                </div>

                <div className="text-center text-sm text-gray-500">
                    {mode === 'request' && (
                        <p>提交申请后需等待管理员审批，审批通过即可使用该账号和密码登录。</p>
                    )}
                </div>
            </div>
        </div>
    );
};