'use client';

import dynamic from 'next/dynamic';

const TubeDropDisplayMVP = dynamic(() => import("@/components/TubeDropDisplayMVP"), {
  ssr: false,
  loading: () => (
    <div className="w-full min-h-screen bg-black text-white flex items-center justify-center">
      <div className="text-white/60">Loading...</div>
    </div>
  )
});

export default function Page() {
  return <TubeDropDisplayMVP />;
}
