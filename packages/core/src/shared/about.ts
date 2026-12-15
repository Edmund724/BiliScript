import { GITHUB_RELEASES_PAGE_URL } from "./release-check.js";

export const BILISCRIPT_ABOUT_URLS = {
  website: "https://edmund724.github.io/BiliScript/",
  github: "https://github.com/Edmund724/BiliScript",
  releases: GITHUB_RELEASES_PAGE_URL,
  issues: "https://github.com/Edmund724/BiliScript/issues",
  privacy: "https://edmund724.github.io/BiliScript/privacy.html",
  license: "https://github.com/Edmund724/BiliScript/blob/main/LICENSE",
  chromeWebStore: "https://chromewebstore.google.com/detail/phffdhelmfigcncecodfdjhlocbeommh",
  edgeAddons: "https://microsoftedge.microsoft.com/addons/detail/nhjeecahklhcjknimgapihnjbeiolpmn",
  firefoxAmo: "https://addons.mozilla.org/zh-CN/firefox/addon/biliscript/"
} as const;

export type AboutPlatform = "extension" | "android";

export type AboutLinkId = "website" | "github" | "releases" | "issues" | "privacy";

export interface AboutLinkItem {
  readonly id: AboutLinkId;
  readonly label: string;
  readonly subtitle: string;
  readonly url: string;
}

export interface AboutAttributionItem {
  readonly name: string;
  readonly role: string;
  readonly url: string;
}

export interface AboutDisclaimerItem {
  readonly title: string;
  readonly body: string;
}

export interface AboutPayload {
  readonly appName: string;
  readonly tagline: string;
  readonly licenseName: string;
  readonly licenseUrl: string;
  readonly licenseText: string;
  readonly links: readonly AboutLinkItem[];
  readonly attributions: readonly AboutAttributionItem[];
  readonly disclaimers: readonly AboutDisclaimerItem[];
}

export const ABOUT_EXTERNAL_LINKS: readonly AboutLinkItem[] = Object.freeze([
  {
    id: "website",
    label: "官方网站",
    subtitle: "edmund724.github.io/BiliScript",
    url: BILISCRIPT_ABOUT_URLS.website
  },
  {
    id: "github",
    label: "GitHub 仓库",
    subtitle: "Edmund724/BiliScript",
    url: BILISCRIPT_ABOUT_URLS.github
  },
  {
    id: "releases",
    label: "更新日志",
    subtitle: "GitHub Releases",
    url: BILISCRIPT_ABOUT_URLS.releases
  },
  {
    id: "issues",
    label: "问题反馈",
    subtitle: "GitHub Issues",
    url: BILISCRIPT_ABOUT_URLS.issues
  },
  {
    id: "privacy",
    label: "隐私政策",
    subtitle: "权限说明与数据去向",
    url: BILISCRIPT_ABOUT_URLS.privacy
  }
]);

export const ABOUT_ATTRIBUTIONS: readonly AboutAttributionItem[] = Object.freeze([
  {
    name: "Bilibili-Obsidian-Clipper",
    role: "二次开发基础",
    url: "https://github.com/haixiong1997/Bilibili-Obsidian-Clipper"
  },
  {
    name: "YouTube Digest",
    role: "界面设计参考",
    url: "https://github.com/zarazhangrui/youtube-digest"
  },
  {
    name: "kiss-translator",
    role: "YouTube 字幕叠层与音频采集参考",
    url: "https://github.com/fishjar/kiss-translator"
  },
  {
    name: "hana-model-catalog",
    role: "思考档位词表参考",
    url: "https://github.com/liliMozi/hana-model-catalog"
  },
  {
    name: "models.dev",
    role: "上游模型能力目录参考",
    url: "https://models.dev/"
  }
]);

export const BILISCRIPT_LICENSE_NAME = "MIT License";

export const BILISCRIPT_LICENSE_TEXT = `MIT License

Copyright (c) 2026 haixiong1997

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const EXTENSION_DISCLAIMERS: readonly AboutDisclaimerItem[] = Object.freeze([
  {
    title: "本地数据",
    body: "API Key、平台配置、笔记、对话与伴看历史及字幕缓存保存在本地浏览器扩展存储中（其中 API Key 等敏感配置以明文形式存储在本地设备，本项目无后端服务器且不提供开发者云端同步服务；仅部分非敏感偏好设置可随浏览器账号同步）。请妥善保管您的设备、浏览器配置文件及导出的文件。"
  },
  {
    title: "用户责任",
    body: "请仅在已登录且有访问权限的前提下合规使用，遵守 B 站、YouTube 用户协议、第三方模型服务条款及相关法律法规。因使用本项目而产生的任何后果均由用户个人承担，与开发者无关。"
  },
  {
    title: "版权声明",
    body: "「哔哩哔哩」及「Bilibili」名称、LOGO 及相关图形为上海幻电信息科技有限公司的注册商标或商标；「YouTube」名称、LOGO 及相关图形为 Google LLC 的注册商标或商标。本项目与上述平台及其关联公司无任何关联、合作、授权或背书关系。"
  }
]);

const ANDROID_DISCLAIMERS: readonly AboutDisclaimerItem[] = Object.freeze([
  {
    title: "本地数据",
    body: "API Key 与平台凭据由本机 Android Keystore 密钥加密存储，字幕缓存、笔记与会话历史仅保存在本机数据库，不参与系统云备份或设备间迁移；本项目无后端服务器且不提供云端同步服务。请妥善保管您的设备及导出的备份文件。"
  },
  {
    title: "用户责任",
    body: "请仅在已登录且有访问权限的前提下合规使用，遵守 B 站用户协议、第三方模型服务条款及相关法律法规。因使用本项目而产生的任何后果均由用户个人承担，与开发者无关。"
  },
  {
    title: "版权声明",
    body: "「哔哩哔哩」及「Bilibili」名称、LOGO 及相关图形为上海幻电信息科技有限公司的注册商标或商标。本项目与哔哩哔哩及其关联公司无任何关联、合作、授权或背书关系。"
  }
]);

export function getAboutDisclaimers(platform: AboutPlatform): readonly AboutDisclaimerItem[] {
  return platform === "android" ? ANDROID_DISCLAIMERS : EXTENSION_DISCLAIMERS;
}

export function getAboutPayload(platform: AboutPlatform): AboutPayload {
  return {
    appName: "BiliScript",
    tagline:
      platform === "android"
        ? "Android 原生视频伴读工作台"
        : "开源的 B 站与 YouTube 视频伴读浏览器扩展",
    licenseName: BILISCRIPT_LICENSE_NAME,
    licenseUrl: BILISCRIPT_ABOUT_URLS.license,
    licenseText: BILISCRIPT_LICENSE_TEXT,
    links: ABOUT_EXTERNAL_LINKS,
    attributions: ABOUT_ATTRIBUTIONS,
    disclaimers: getAboutDisclaimers(platform)
  };
}
