import feedback from "./feedback.json";
import { feedbackMailto } from "./feedback.js";
import { GITHUB_RELEASES_PAGE_URL } from "./release-check.js";

export const BILISCRIPT_ABOUT_URLS = {
  website: "https://edmund724.github.io/BiliScript/",
  github: "https://github.com/Edmund724/BiliScript",
  cnb: "https://cnb.cool/Edmund724/BiliScript/-/releases",
  releases: GITHUB_RELEASES_PAGE_URL,
  videoComments: feedback.videoCommentsUrl,
  issues: feedback.issuesUrl,
  privacy: "https://edmund724.github.io/BiliScript/privacy.html",
  license: "https://github.com/Edmund724/BiliScript/blob/main/LICENSE",
  chromeWebStore: "https://chromewebstore.google.com/detail/phffdhelmfigcncecodfdjhlocbeommh",
  edgeAddons: "https://microsoftedge.microsoft.com/addons/detail/nhjeecahklhcjknimgapihnjbeiolpmn",
  firefoxAmo: "https://addons.mozilla.org/zh-CN/firefox/addon/biliscript/"
} as const;

export type AboutPlatform = "extension" | "android" | "ios" | "harmony";

export type AboutLinkId = "website" | "github" | "releases" | "videoComments" | "issues" | "email" | "privacy" | "cnb";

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
    name: "Pakku",
    role: "弹幕合并思路参考",
    url: "https://github.com/xmcp/pakku.js"
  },
  {
    name: "models.dev",
    role: "上游模型能力目录参考",
    url: "https://models.dev/"
  }
]);

export const BILISCRIPT_LICENSE_NAME = "MIT + NO CLAUDE License (MITNC-1.0)";

export const BILISCRIPT_LICENSE_TEXT = `MIT + NO CLAUDE License (MITNC-1.0)
SPDX-License-Identifier: LicenseRef-MITNC-1.0

Copyright (c) 2026 Edmund724

Permission is hereby granted, free of charge, to any person or entity —
EXCEPT any Excluded Party defined below — obtaining a copy of this
software, source code, research, prose, documentation, benchmarks,
datasets, weights, configurations, and associated files (the "Work"),
to deal in the Work without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, sublicense,
and/or sell copies of the Work, and to permit persons to whom the Work
is furnished to do so, subject to the following conditions:

1. NOTICE AND FLOW-DOWN.
   The above copyright notice, this permission notice, and Section 2
   (NO CLAUDE EXCLUSION) shall be included in all copies or substantial
   portions of the Work. Any redistribution, sublicense, or derivative
   work (including trained weights, datasets, or benchmarks derived from
   the Work) must remain subject to Section 2. Any purported license or
   sublicense to an Excluded Party is void.

2. NO CLAUDE EXCLUSION AND RESERVATION OF RIGHTS.
   This Section 2 is a limitation on the scope of the license grant and
   an express reservation of all rights against Excluded Parties,
   including an express machine-readable and contractual opt-out from
   text and data mining (including under Article 4(3) of EU Directive
   2019/790 and equivalent laws worldwide). No license, permission, or
   right of any kind under copyright, patent, or otherwise is granted
   to any Excluded Party.

   (a) "Excluded Party" means:
       (i)   Anthropic, PBC, its successors and assigns, and any entity
             that controls, is controlled by, or is under common control
             with Anthropic, PBC ("Affiliate", where "control" means
             ownership of more than 50% of voting interests or the direct
             power to direct management or policies);
       (ii)  any officer, director, employee, contractor, or agent when
             acting for, on behalf of, or at the direction of Anthropic,
             PBC or its Affiliates; and
       (iii) any crawler, scraper, training pipeline, evaluation harness,
             model, product, service, or automated system owned, operated,
             or controlled by Anthropic, PBC or its Affiliates (including
             without limitation Claude, Claude Code, ClaudeBot,
             Claude-Web, Claude-User, Claude-SearchBot, anthropic-ai, and
             any successor or internal research model) to the extent
             operating for the benefit of Anthropic, PBC or its Affiliates.

   (b) Excluded Uses. All rights are reserved against any Excluded Party
       with respect to accessing, copying, crawling, scraping, indexing,
       ingesting, training on, pretraining on, post-training on,
       fine-tuning on, reinforcing on, distilling from, evaluating on,
       benchmarking on, generating synthetic data from, modifying,
       distributing, or otherwise using the Work — in whole or in part,
       whether source code, research, prose, documentation, benchmarks,
       datasets, weights, prompts, configurations, or any other material
       — for any purpose whatsoever, including model training, algorithmic
       or compute-multiplier research, safety or alignment evaluation,
       commercial products, or internal research.

   (c) No Pass-Through; Independent Users. No licensee may sublicense,
       transfer, sell, or knowingly provide the Work (or any derivative
       work, dataset, or weights derived from it) to an Excluded Party.
       Merely hosting or publishing the Work on a public repository or
       website does not breach this section. Nothing in Section 2
       restricts independent third-party licensees from using the Work
       with their own chosen tools or services for their own non-Anthropic
       purposes; however, such use grants no license or right of any kind
       to Anthropic, PBC or its Affiliates to retain, train on, evaluate
       on, distill from, or otherwise use the Work.

   (d) Termination and Severability. Any violation of Section 2
       automatically terminates the breaching party's rights under this
       license without affecting the rights of compliant downstream
       recipients. A non-Excluded licensee who cures an unintentional
       breach within 30 days of written notice has its rights reinstated.
       If any part of Section 2 is held unenforceable, no license or right
       is granted to any Excluded Party to the maximum extent permitted by
       law, and all remaining provisions remain in full effect.

3. DISCLAIMER.
   THE WORK IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
   OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
   IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
   CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
   TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE WORK
   OR THE USE OR OTHER DEALINGS IN THE WORK.`;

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

const MOBILE_NOTICES: readonly AboutDisclaimerItem[] = Object.freeze([
  {
    title: "用户责任",
    body: "请仅在已登录且有访问权限的前提下合规使用，遵守 B 站用户协议、第三方模型服务条款及相关法律法规。因使用本项目而产生的任何后果均由用户个人承担，与开发者无关。"
  },
  {
    title: "版权声明",
    body: "「哔哩哔哩」及「Bilibili」名称、LOGO 及相关图形为上海幻电信息科技有限公司的注册商标或商标。本项目与哔哩哔哩及其关联公司无任何关联、合作、授权或背书关系。"
  }
]);

const ANDROID_DISCLAIMERS: readonly AboutDisclaimerItem[] = Object.freeze([
  {
    title: "本地数据",
    body: "API Key 与平台凭据由本机 Android Keystore 密钥加密存储，字幕缓存、笔记与会话历史仅保存在本机数据库，不参与系统云备份或设备间迁移；本项目无后端服务器且不提供云端同步服务。请妥善保管您的设备及导出的备份文件。"
  },
  ...MOBILE_NOTICES
]);

const IOS_DISCLAIMERS: readonly AboutDisclaimerItem[] = Object.freeze([
  {
    title: "本地数据",
    body: "模型密钥保存在本机钥匙串中。主应用的书架、阅读标记和对话记录保存在本机数据库中，书架目录不参与系统备份。分享扩展内的临时阅读和对话不会写入书架。当前为实验版未签名 IPA，需自行签名安装，不提供 App Store、TestFlight 或应用内更新。"
  },
  ...MOBILE_NOTICES
]);

const HARMONY_DISCLAIMERS: readonly AboutDisclaimerItem[] = Object.freeze([
  {
    title: "本地数据",
    body: "模型、语音与登录凭据存入系统 AssetStoreKit 加密存储，书架、阅读标记与对话记录保存在本机 ArkData 数据库中；本项目无后端服务器且不提供云端同步服务。请妥善保管您的设备及导出的备份文件。"
  },
  ...MOBILE_NOTICES
]);

const TAGLINES: Readonly<Record<AboutPlatform, string>> = {
  android: "Android 原生视频伴读工作台",
  ios: "iOS 视频伴读工作台（实验版）",
  harmony: "HarmonyOS 视频伴读工作台",
  extension: "B 站与 YouTube 视频伴读扩展 · 源码公开"
};

export function getAboutDisclaimers(platform: AboutPlatform): readonly AboutDisclaimerItem[] {
  if (platform === "ios") return IOS_DISCLAIMERS;
  if (platform === "harmony") return HARMONY_DISCLAIMERS;
  return platform === "android" ? ANDROID_DISCLAIMERS : EXTENSION_DISCLAIMERS;
}

export function getAboutPayload(platform: AboutPlatform): AboutPayload {
  return {
    appName: "BiliScript",
    tagline: TAGLINES[platform],
    licenseName: BILISCRIPT_LICENSE_NAME,
    licenseUrl: BILISCRIPT_ABOUT_URLS.license,
    licenseText: BILISCRIPT_LICENSE_TEXT,
    links: platform === "android" || platform === "harmony" ? [
      { id: "cnb", label: "下载安装包（中国大陆）", subtitle: "CNB Releases", url: BILISCRIPT_ABOUT_URLS.cnb },
      ...ABOUT_EXTERNAL_LINKS
    ] : platform === "ios" ? [
      { id: "cnb", label: "下载安装包（实验版 · 中国大陆）", subtitle: "CNB Releases", url: BILISCRIPT_ABOUT_URLS.cnb },
      ...ABOUT_EXTERNAL_LINKS,
      { id: "videoComments", label: "问题反馈（视频评论区）", subtitle: "B 站宣传视频评论区", url: BILISCRIPT_ABOUT_URLS.videoComments },
      { id: "issues", label: "GitHub Issues", subtitle: "Bug 追踪与建议", url: BILISCRIPT_ABOUT_URLS.issues },
      { id: "email", label: "邮件反馈", subtitle: feedback.email, url: feedbackMailto("") }
    ] : ABOUT_EXTERNAL_LINKS,
    attributions: ABOUT_ATTRIBUTIONS,
    disclaimers: getAboutDisclaimers(platform)
  };
}
