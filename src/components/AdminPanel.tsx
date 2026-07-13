import React, { useEffect, useState } from 'react';
import { useAdminStore } from '../store/adminStore';
import { isApiConfigured } from '../lib/api';
import type { UserRole, UserStatus } from '../store/types';

type Tab = 'users' | 'requests';

export const AdminPanel: React.FC = () => {
    const [activeTab, setActiveTab] = useState<Tab>('users');
    const {
        users,
        requests,
        isLoading,
        error,
        fetchUsers,
        fetchRequests,
        approveRequest,
        rejectRequest,
        updateUserRole,
        updateUserStatus,
        deleteUser,
        clearError,
    } = useAdminStore();

    // 如果没有配置 Supabase，显示提示信息
    if (!isApiConfigured) {
        return (
            <div className="min-h-screen bg-gray-50 py-12 px-4 sm:px-6 lg:px-8">
                <div className="max-w-4xl mx-auto text-center">
                    <h1 className="text-3xl font-bold text-gray-900">
                        管理员后台
                    </h1>
                    <div className="mt-6 p-4 bg-blue-50 border border-blue-200 rounded-lg text-left">
                        <p className="text-sm text-blue-800">
                            当前是本地管理员模式。要启用 Python + MySQL 的远程用户管理，请先配置后端 API。
                        </p>
                    </div>
                </div>
            </div>
        );
    }

    useEffect(() => {
        if (activeTab === 'users') {
            fetchUsers();
        } else {
            fetchRequests();
        }
    }, [activeTab]);

    const handleApprove = async (requestId: string) => {
        if (confirm('确定要批准这个申请吗？')) {
            try {
                await approveRequest(requestId);
            } catch (err) {
                // 错误在 store 中处理
            }
        }
    };

    const handleReject = async (requestId: string) => {
        const note = prompt('请输入拒绝理由（可选）：');
        if (note !== null) {
            try {
                await rejectRequest(requestId, note || undefined);
            } catch (err) {
                // 错误在 store 中处理
            }
        }
    };

    const handleRoleChange = async (userId: string, newRole: UserRole) => {
        try {
            await updateUserRole(userId, newRole);
        } catch (err) {
            // 错误在 store 中处理
        }
    };

    const handleStatusChange = async (userId: string, newStatus: UserStatus) => {
        try {
            await updateUserStatus(userId, newStatus);
        } catch (err) {
            // 错误在 store 中处理
        }
    };

    const handleDeleteUser = async (userId: string) => {
        if (confirm('确定要删除这个用户吗？此操作不可恢复。')) {
            try {
                await deleteUser(userId);
            } catch (err) {
                // 错误在 store 中处理
            }
        }
    };

    const renderUsers = () => (
        <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                    <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            用户
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            角色
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            状态
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            创建时间
                        </th>
                        <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                            操作
                        </th>
                    </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                    {users.map((user) => (
                        <tr key={user.id}>
                            <td className="px-6 py-4 whitespace-nowrap">
                                <div className="text-sm font-medium text-gray-900">
                                    {user.name}
                                </div>
                                <div className="text-sm text-gray-500">{user.email}</div>
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap">
                                <select
                                    value={user.role}
                                    onChange={(e) => handleRoleChange(user.id, e.target.value as UserRole)}
                                    className="text-sm border-gray-300 rounded-md shadow-sm focus:border-blue-500 focus:ring-blue-500"
                                >
                                    <option value="user">用户</option>
                                    <option value="admin">管理员</option>
                                </select>
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap">
                                <select
                                    value={user.status}
                                    onChange={(e) => handleStatusChange(user.id, e.target.value as UserStatus)}
                                    className="text-sm border-gray-300 rounded-md shadow-sm focus:border-blue-500 focus:ring-blue-500"
                                >
                                    <option value="active">启用</option>
                                    <option value="disabled">禁用</option>
                                </select>
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                {new Date(user.created_at).toLocaleDateString()}
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                                <button
                                    onClick={() => handleDeleteUser(user.id)}
                                    className="text-red-600 hover:text-red-900"
                                >
                                    删除
                                </button>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {users.length === 0 && !isLoading && (
                <div className="text-center py-8 text-gray-500">
                    暂无用户
                </div>
            )}
        </div>
    );

    const renderRequests = () => (
        <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                    <tr>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            申请人
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            申请理由
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            状态
                        </th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                            申请时间
                        </th>
                        <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                            操作
                        </th>
                    </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                    {requests.map((request) => (
                        <tr key={request.id}>
                            <td className="px-6 py-4 whitespace-nowrap">
                                <div className="text-sm font-medium text-gray-900">
                                    {request.name}
                                </div>
                                <div className="text-sm text-gray-500">{request.email}</div>
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                {request.reason || '无'}
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap">
                                <span className={`inline-flex px-2 py-1 text-xs font-semibold rounded-full ${
                                    request.status === 'pending'
                                        ? 'bg-yellow-100 text-yellow-800'
                                        : request.status === 'approved'
                                        ? 'bg-green-100 text-green-800'
                                        : 'bg-red-100 text-red-800'
                                }`}>
                                    {request.status === 'pending'
                                        ? '待审批'
                                        : request.status === 'approved'
                                        ? '已批准'
                                        : '已拒绝'}
                                </span>
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                                {new Date(request.created_at).toLocaleDateString()}
                            </td>
                            <td className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium space-x-2">
                                {request.status === 'pending' && (
                                    <>
                                        <button
                                            onClick={() => handleApprove(request.id)}
                                            className="text-green-600 hover:text-green-900"
                                        >
                                            批准
                                        </button>
                                        <button
                                            onClick={() => handleReject(request.id)}
                                            className="text-red-600 hover:text-red-900"
                                        >
                                            拒绝
                                        </button>
                                    </>
                                )}
                                {request.review_note && (
                                    <div className="text-xs text-gray-400 mt-1">
                                        备注：{request.review_note}
                                    </div>
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {requests.length === 0 && !isLoading && (
                <div className="text-center py-8 text-gray-500">
                    暂无申请
                </div>
            )}
        </div>
    );

    return (
        <div className="min-h-screen bg-gray-50 py-12 px-4 sm:px-6 lg:px-8">
            <div className="max-w-7xl mx-auto">
                <div className="mb-8">
                    <h1 className="text-3xl font-bold text-gray-900">
                        管理员后台
                    </h1>
                    <p className="text-gray-600 mt-2">
                        管理用户和审批申请
                    </p>
                </div>

                {/* 标签页 */}
                <div className="mb-6">
                    <nav className="flex space-x-4">
                        <button
                            onClick={() => setActiveTab('users')}
                            className={`px-4 py-2 rounded-md text-sm font-medium ${
                                activeTab === 'users'
                                    ? 'bg-blue-100 text-blue-700'
                                    : 'text-gray-500 hover:text-gray-700'
                            }`}
                        >
                            用户管理
                        </button>
                        <button
                            onClick={() => setActiveTab('requests')}
                            className={`px-4 py-2 rounded-md text-sm font-medium ${
                                activeTab === 'requests'
                                    ? 'bg-blue-100 text-blue-700'
                                    : 'text-gray-500 hover:text-gray-700'
                            }`}
                        >
                            申请审批
                            {requests.filter((r) => r.status === 'pending').length > 0 && (
                                <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-800">
                                    {requests.filter((r) => r.status === 'pending').length}
                                </span>
                            )}
                        </button>
                    </nav>
                </div>

                {/* 错误提示 */}
                {error && (
                    <div className="mb-4 p-3 bg-red-100 border border-red-400 text-red-700 rounded">
                        {error}
                        <button
                            onClick={clearError}
                            className="ml-2 text-red-500 hover:text-red-700"
                        >
                            ×
                        </button>
                    </div>
                )}

                {/* 加载状态 */}
                {isLoading && (
                    <div className="text-center py-8">
                        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
                        <p className="mt-2 text-gray-500">加载中...</p>
                    </div>
                )}

                {/* 内容区域 */}
                {!isLoading && (
                    <div className="bg-white shadow overflow-hidden sm:rounded-md">
                        {activeTab === 'users' ? renderUsers() : renderRequests()}
                    </div>
                )}
            </div>
        </div>
    );
};
