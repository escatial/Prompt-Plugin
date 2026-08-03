import React, { useEffect } from 'react';
import { useAuthStore } from '../store/authStore';
import { LoginForm } from './LoginForm';
import Sidebar from '../sidepanel/Sidebar';

export const AuthWrapper: React.FC = () => {
    const { isAuthenticated, isLoading, refreshUser } = useAuthStore();

    useEffect(() => {
        refreshUser();
        const listener = (changes: { [key: string]: chrome.storage.StorageChange }, areaName: string) => {
            if (areaName === 'local' && changes['prompt-sidebar-api-token']?.newValue === undefined) {
                refreshUser();
            }
        };
        chrome.storage.onChanged.addListener(listener);
        return () => chrome.storage.onChanged.removeListener(listener);
    }, [refreshUser]);

    if (isLoading) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-gray-50">
                <div className="text-center">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mx-auto"></div>
                    <p className="mt-2 text-gray-500">加载中...</p>
                </div>
            </div>
        );
    }

    if (!isAuthenticated) {
        return <LoginForm />;
    }

    return <Sidebar />;
};
