import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  turbopack: {
    resolveAlias: {
      // exceljs 가 쓰는 unzipper 0.12 는 아마존 저장소(S3)에서 여는 기능 때문에 이 패키지를 찾는다.
      // 우리는 그 기능을 부르지 않고 패키지도 설치하지 않으므로 빈 모듈로 잇는다 (없으면 빌드가 멈춘다).
      '@aws-sdk/client-s3': './lib/empty-module.ts',
    },
  },
};

export default nextConfig;
