export const nativeProvidersI18n = {
  "en": {
    "settings.providers.native.description": "Native model providers. Open one to manage accounts and models.",
    "settings.providers.native.customDescription": "Configure a native provider endpoint, protocol, and models for this workspace.",
    "settings.providers.native.secretHint": "Secrets are write-only. Leave the API key blank to keep the stored credential.",
    "settings.providers.native.configuredHeaders": "Configured header names: {names}",
    "settings.providers.native.replaceHeaders": "Replace all stored headers",
    "settings.providers.native.invalidConfiguration": "Check the provider ID, endpoint, unique header and model names, positive model limits, and model metadata JSON.",
    "settings.providers.native.browserCookies": "Complete sign-in and paste the {cookies} cookie value.",
    "settings.providers.native.oauthFailureHint": "Sign-in could not complete. If the provider configuration changed, cancel this attempt and start sign-in again."
  },
  "zh-CN": {
    "settings.providers.native.description": "原生模型提供商。打开即可管理账号和模型。",
    "settings.providers.native.customDescription": "为此工作区配置原生提供商的端点、协议和模型。",
    "settings.providers.native.secretHint": "密钥仅可写入。将 API 密钥留空可保留已存储的凭据。",
    "settings.providers.native.configuredHeaders": "已配置的请求头名称：{names}",
    "settings.providers.native.replaceHeaders": "替换全部已存储的请求头",
    "settings.providers.native.invalidConfiguration": "请检查提供商 ID、端点、请求头和模型名称的唯一性、正数模型限制以及元数据 JSON。",
    "settings.providers.native.browserCookies": "完成登录并粘贴 {cookies} Cookie 的值。",
    "settings.providers.native.oauthFailureHint": "无法完成登录。如果提供商配置已更改，请取消本次尝试并重新登录。"
  },
} as const;
