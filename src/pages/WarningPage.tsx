import React from 'react';
import { ArrowLeft, ShieldAlert } from 'lucide-react';
import { useApp } from '@/store/appStore';

/** Phase 7 (T7.4): Disclaimer / Warning page mirroring MoonTVPlus `/warning`. */
export const WarningPage: React.FC = () => {
  const { goBack, navigate } = useApp();

  return (
    <div className="max-w-2xl mx-auto py-12 px-4 space-y-6 animate-fade-in">
      <div className="rounded-3xl p-6 sm:p-8 bg-white/85 dark:bg-gray-900/75 border border-amber-500/30 shadow-xl space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-amber-500/15 text-amber-500 flex items-center justify-center flex-shrink-0">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold">免责声明</h1>
          </div>
        </div>

        <div className="space-y-3 text-xs sm:text-sm text-gray-700 dark:text-gray-300 leading-relaxed">
          <p>
            1. 本应用仅为本地视频聚合与播放工具，本身<strong>不提供、不存储、不分发</strong>任何视频、直播或网盘内容。
          </p>
          <p>
            2. 所有视频源、直播源、网盘搜索及账号凭证均由用户自行配置，仅保存在本地设备中。
          </p>
          <p>
            3. 请仅用于合法授权的个人影音管理与公开资源播放，相关版权与法律责任由使用者及内容提供方自行承担。
          </p>
          <p>
            4. 请勿随意导入来源不明的自定义脚本或规则。
          </p>
        </div>

        <div className="flex items-center gap-2.5 pt-2">
          <button
            type="button"
            onClick={goBack}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-brand-600 hover:bg-brand-500 text-white"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>我已知晓，返回</span>
          </button>
          <button
            type="button"
            onClick={() => navigate({ name: 'home' })}
            className="px-4 py-2 rounded-xl text-xs font-medium bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 dark:hover:bg-gray-700"
          >
            回到首页
          </button>
        </div>
      </div>
    </div>
  );
};
