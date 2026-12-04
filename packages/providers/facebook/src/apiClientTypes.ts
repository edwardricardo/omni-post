/**
 * @file apiClientTypes.ts
 * @description Type definitions for the Facebook Graph API client.
 * Consumed by apiClient.ts and any module that needs Facebook API types.
 * @layer infrastructure
 */

export interface FacebookCredentials {
  accessToken: string;
  pageId: string;
  appId: string;
  appSecret: string;
  longLivedToken?: string;
  instagramBusinessAccountId?: string;
  adAccountId?: string;
  [key: string]: string | undefined;
}

export interface FacebookError {
  message: string;
  type: string;
  code: number;
  error_subcode?: number;
  fbtrace_id?: string;
}

export interface FacebookRateLimitInfo {
  callCount: number;
  totalTime: number;
  totalCpuTime: number;
  type: "application" | "page";
  resetTime?: number;
}

export interface FacebookBusinessAccount {
  id: string;
  name: string;
  verification_status?: string;
  timezone_id?: string;
  currency?: string;
}

export interface FacebookPagePostResponse {
  id: string;
  created_time?: string;
  message?: string;
  permalink_url?: string;
}

export interface FacebookMediaUploadResponse {
  id: string;
  media_key: string;
  size: number;
  post_id?: string;
  url?: string;
  thumbnail_url?: string;
}

export interface FacebookPageInsightsResponse {
  impressions: number;
  engagements: number;
  likes: number;
  shares: number;
  comments: number;
  clicks: number;
}

export interface FacebookPageResponse {
  id: string;
  name: string;
  username?: string;
  access_token?: string;
}
