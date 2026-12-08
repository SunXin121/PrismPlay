import React from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { api, getErrorMessage } from '@/lib/api';
import { useApp } from '@/store/appStore';
import {
  SETTINGS_CARD_CLS,
  SETTINGS_INPUT_CLS,
  SETTINGS_LABEL_CLS,
  type SettingsSectionProps,
} from './shared';

export const PansouSettingsSection: React.FC<SettingsSectionProps> = ({
  draft,
  setDraft,
  testing,
  setTesting,
}) => {
  const { showToast } = useApp();

  return (
    <div className={SETTINGS_CARD_CLS}>
      <div className="flex items-center justify-between">
        <h2 className="text-base font-bold">网盘搜索 (PanSou)</h2>
        <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
          <input
            type="checkbox"
            checked={draft.pansou.enabled}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                pansou: { ...prev.pansou, enabled: e.target.checked },
              }))
            }
            className="accent-brand-500 w-4 h-4"
          />
          <span>启用</span>
        </label>
      </div>

      <div>
        <label className={SETTINGS_LABEL_CLS}>API 地址</label>
        <input
          type="text"
          value={draft.pansou.apiUrl}
          onChange={(e) =>
            setDraft((prev) => ({
              ...prev,
              pansou: { ...prev.pansou, apiUrl: e.target.value },
            }))
          }
          placeholder="https://pansou.example.com"
          className={SETTINGS_INPUT_CLS}
        />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className={SETTINGS_LABEL_CLS}>用户名（可选）</label>
          <input
            type="text"
            value={draft.pansou.username}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                pansou: { ...prev.pansou, username: e.target.value },
              }))
            }
            className={SETTINGS_INPUT_CLS}
          />
        </div>
        <div>
          <label className={SETTINGS_LABEL_CLS}>密码（可选）</label>
          <input
            type="password"
            value={draft.pansou.password}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                pansou: { ...prev.pansou, password: e.target.value },
              }))
            }
            className={SETTINGS_INPUT_CLS}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-gray-200/60 dark:border-gray-800">
        <div>
          <label className={SETTINGS_LABEL_CLS}>
            关键词黑名单
          </label>
          <textarea
            rows={2}
            value={(draft.pansou.keywordBlacklist || []).join('\n')}
            onChange={(e) => {
              const list = e.target.value
                .split(/[\n,，]+/)
                .map((s) => s.trim())
                .filter(Boolean);
              setDraft((prev) => ({
                ...prev,
                pansou: { ...prev.pansou, keywordBlacklist: list },
              }));
            }}
            placeholder="例如：广告&#10;引流&#10;抢先版&#10;TC"
            className={`${SETTINGS_INPUT_CLS} text-xs`}
          />
        </div>
        <div className="flex flex-col justify-center">
          <label className="flex items-center justify-between px-3.5 py-3 rounded-xl bg-gray-50 dark:bg-gray-800/60 border border-gray-200/60 dark:border-gray-700/50 cursor-pointer">
            <span className="text-xs font-semibold">优先显示已配置网盘</span>
            <input
              type="checkbox"
              checked={draft.pansou.prioritizeConfigured !== false}
              onChange={(e) =>
                setDraft((prev) => ({
                  ...prev,
                  pansou: { ...prev.pansou, prioritizeConfigured: e.target.checked },
                }))
              }
              className="accent-brand-500 w-4 h-4"
            />
          </label>
        </div>
      </div>

      <button
        type="button"
        disabled={testing === 'pansou'}
        onClick={async () => {
          setTesting('pansou');
          try {
            const msg = await api.pansouHealthCheck(draft.pansou.apiUrl);
            showToast(msg, 'success');
          } catch (e) {
            showToast(getErrorMessage(e, '连接 PanSou 失败'), 'error');
          } finally {
            setTesting(null);
          }
        }}
        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50"
      >
        {testing === 'pansou' ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
        ) : (
          <CheckCircle2 className="w-3.5 h-3.5" />
        )}
        <span>测试连接</span>
      </button>
    </div>
  );
};
