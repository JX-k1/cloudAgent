<script setup lang="ts">
defineProps<{ variant: string }>();
</script>

<template>
  <svg
    class="showcase-art"
    viewBox="0 0 400 250"
    preserveAspectRatio="xMidYMid slice"
    aria-hidden="true"
  >
    <template v-if="variant === 'env'">
      <defs>
        <linearGradient id="env-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#DDF8EF" />
          <stop offset="1" stop-color="#71C8C5" />
        </linearGradient>
        <linearGradient id="env-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#FFFFFF" />
          <stop offset="1" stop-color="#E4F5F1" />
        </linearGradient>
      </defs>
      <rect width="400" height="250" fill="url(#env-bg)" />
      <circle cx="346" cy="34" r="72" fill="#FFFFFF" opacity="0.28" />
      <circle cx="34" cy="216" r="82" fill="#0F766E" opacity="0.08" />
      <path d="M28 188c2-34 30-50 56-44-5 25-23 42-56 44Z" fill="#0F766E" opacity="0.46" />
      <path d="M38 207c17-28 43-34 63-19-15 20-37 27-63 19Z" fill="#0F766E" opacity="0.3" />
      <ellipse cx="202" cy="216" rx="102" ry="12" fill="#0B4F4A" opacity="0.16" />
      <rect x="132" y="66" width="136" height="138" rx="32" fill="url(#env-body)" />
      <rect x="145" y="81" width="110" height="79" rx="22" fill="#10312F" />
      <text x="200" y="133" text-anchor="middle" font-family="system-ui, sans-serif" font-size="32" font-weight="800" fill="#B9F7E6">24°</text>
      <circle cx="241" cy="96" r="4" fill="#4ADE80" />
      <path d="M162 108c9-10 18-10 27 0M165 116c7-8 14-8 21 0" fill="none" stroke="#7DD3FC" stroke-width="3" stroke-linecap="round" />
      <circle cx="166" cy="184" r="5" fill="#0F766E" opacity="0.25" />
      <circle cx="184" cy="184" r="5" fill="#0F766E" opacity="0.25" />
      <circle cx="202" cy="184" r="5" fill="#0F766E" opacity="0.25" />
      <rect x="222" y="178" width="30" height="12" rx="6" fill="#0F766E" opacity="0.24" />
    </template>

    <template v-else-if="variant === 'garden'">
      <defs>
        <linearGradient id="garden-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#F3F8E8" />
          <stop offset="1" stop-color="#A7D8A4" />
        </linearGradient>
        <linearGradient id="garden-pot" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#FFF8ED" />
          <stop offset="1" stop-color="#E9D5BA" />
        </linearGradient>
      </defs>
      <rect width="400" height="250" fill="url(#garden-bg)" />
      <circle cx="56" cy="46" r="58" fill="#FFFFFF" opacity="0.35" />
      <circle cx="358" cy="204" r="78" fill="#386641" opacity="0.1" />
      <ellipse cx="204" cy="224" rx="98" ry="11" fill="#31572C" opacity="0.15" />
      <path d="M201 157c-3-37-17-59-32-77" fill="none" stroke="#3F7D3A" stroke-width="6" stroke-linecap="round" />
      <path d="M202 142c2-33 15-55 34-70" fill="none" stroke="#3F7D3A" stroke-width="6" stroke-linecap="round" />
      <ellipse cx="161" cy="85" rx="34" ry="17" transform="rotate(-38 161 85)" fill="#4F9D4A" />
      <ellipse cx="235" cy="82" rx="32" ry="16" transform="rotate(36 235 82)" fill="#6DBB63" />
      <ellipse cx="184" cy="58" rx="28" ry="14" transform="rotate(-62 184 58)" fill="#7BC671" />
      <ellipse cx="220" cy="58" rx="25" ry="13" transform="rotate(58 220 58)" fill="#4F9D4A" />
      <path d="M164 159h78l-12 55c-2 8-11 13-27 13s-25-5-27-13l-12-55Z" fill="url(#garden-pot)" />
      <rect x="155" y="148" width="96" height="18" rx="9" fill="#FFF8ED" />
      <path d="M232 140c25-19 45-14 59 7" fill="none" stroke="#0EA5E9" stroke-width="6" stroke-linecap="round" />
      <path d="M282 143c4 7 11 7 15 0" fill="none" stroke="#0EA5E9" stroke-width="5" stroke-linecap="round" />
      <path d="M300 159c2 8 12 8 14 0l-7-11-7 11Z" fill="#38BDF8" />
      <path d="M324 130c2 6 9 6 11 0l-5.5-9-5.5 9Z" fill="#7DD3FC" />
      <circle cx="100" cy="163" r="34" fill="#FFFFFF" />
      <circle cx="100" cy="163" r="28" fill="#12312F" />
      <text x="100" y="169" text-anchor="middle" font-family="system-ui, sans-serif" font-size="16" font-weight="800" fill="#B9F7E6">42%</text>
      <path d="M75 196c13 6 28 6 41 0" fill="none" stroke="#3F7D3A" stroke-width="4" stroke-linecap="round" opacity="0.55" />
    </template>

    <template v-else-if="variant === 'robot'">
      <defs>
        <linearGradient id="robot-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#F4E9FF" />
          <stop offset="1" stop-color="#F7C7DA" />
        </linearGradient>
        <linearGradient id="robot-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#FFFFFF" />
          <stop offset="1" stop-color="#E9E2FF" />
        </linearGradient>
      </defs>
      <rect width="400" height="250" fill="url(#robot-bg)" />
      <circle cx="340" cy="52" r="62" fill="#FFFFFF" opacity="0.32" />
      <circle cx="46" cy="204" r="72" fill="#7C3AED" opacity="0.08" />
      <ellipse cx="201" cy="220" rx="98" ry="12" fill="#4C1D95" opacity="0.14" />
      <rect x="177" y="62" width="48" height="24" rx="12" fill="#8B5CF6" />
      <circle cx="201" cy="55" r="10" fill="#FDE68A" stroke="#FFFFFF" stroke-width="4" />
      <path d="M126 102 108 73l38 16Z" fill="#8B5CF6" />
      <path d="M276 102 294 73l-38 16Z" fill="#8B5CF6" />
      <rect x="128" y="88" width="146" height="118" rx="40" fill="url(#robot-body)" />
      <rect x="148" y="110" width="106" height="70" rx="24" fill="#171A35" />
      <rect x="166" y="130" width="18" height="24" rx="9" fill="#7DD3FC" />
      <rect x="218" y="130" width="18" height="24" rx="9" fill="#7DD3FC" />
      <path d="M183 160c11 10 26 10 37 0" fill="none" stroke="#C4B5FD" stroke-width="5" stroke-linecap="round" />
      <circle cx="160" cy="155" r="5" fill="#FB7185" opacity="0.65" />
      <circle cx="242" cy="155" r="5" fill="#FB7185" opacity="0.65" />
      <rect x="144" y="200" width="38" height="20" rx="10" fill="#7C3AED" opacity="0.72" />
      <rect x="220" y="200" width="38" height="20" rx="10" fill="#7C3AED" opacity="0.72" />
      <rect x="106" y="128" width="26" height="46" rx="13" fill="#A78BFA" />
      <rect x="270" y="128" width="26" height="46" rx="13" fill="#A78BFA" />
      <path d="M52 82l4 10 10 4-10 4-4 10-4-10-10-4 10-4 4-10ZM346 133l3 8 8 3-8 3-3 8-3-8-8-3 8-3 3-8Z" fill="#FFFFFF" opacity="0.72" />
      <g>
        <rect x="308" y="74" width="62" height="42" rx="17" fill="#FFFFFF" opacity="0.9" />
        <path d="m315 86 6 12 6-12M331 87v16M344 86l5 8-5 8M354 87v15" fill="none" stroke="#8B5CF6" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
      </g>
    </template>

    <template v-else-if="variant === 'health'">
      <defs>
        <linearGradient id="health-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#FFF2E5" />
          <stop offset="1" stop-color="#FFC1A5" />
        </linearGradient>
        <linearGradient id="health-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#FFFFFF" />
          <stop offset="1" stop-color="#FFF0E8" />
        </linearGradient>
      </defs>
      <rect width="400" height="250" fill="url(#health-bg)" />
      <circle cx="62" cy="48" r="64" fill="#FFFFFF" opacity="0.32" />
      <circle cx="350" cy="206" r="76" fill="#C2410C" opacity="0.08" />
      <ellipse cx="200" cy="222" rx="112" ry="12" fill="#7C2D12" opacity="0.13" />
      <path d="M42 78h46l12-15 16 32 14-24 11 7h28" fill="none" stroke="#FB7185" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" opacity="0.72" />
      <rect x="100" y="90" width="200" height="118" rx="32" fill="url(#health-body)" />
      <rect x="116" y="105" width="168" height="38" rx="13" fill="#1F2937" />
      <text x="132" y="131" font-family="system-ui, sans-serif" font-size="22" font-weight="800" fill="#A7F3D0">08:00</text>
      <circle cx="256" cy="124" r="7" fill="#FB7185" />
      <path d="M264 117c3-4 8-3 9 1 1-4 6-5 9-1 4 5-9 12-9 12s-13-7-9-12Z" fill="#FB7185" transform="translate(-4 -2) scale(.82)" />
      <rect x="116" y="156" width="36" height="36" rx="10" fill="#FFF1E8" />
      <rect x="160" y="156" width="36" height="36" rx="10" fill="#FFF1E8" />
      <rect x="204" y="156" width="36" height="36" rx="10" fill="#FFF1E8" />
      <rect x="248" y="156" width="36" height="36" rx="10" fill="#FFF1E8" />
      <rect x="127" y="165" width="14" height="18" rx="7" fill="#FB7185" />
      <rect x="171" y="165" width="14" height="18" rx="7" fill="#60A5FA" />
      <rect x="215" y="165" width="14" height="18" rx="7" fill="#FBBF24" />
      <rect x="259" y="165" width="14" height="18" rx="7" fill="#34D399" />
      <rect x="322" y="145" width="54" height="24" rx="12" fill="#FFFFFF" opacity="0.8" transform="rotate(18 322 145)" />
      <rect x="323" y="146" width="25" height="24" rx="12" fill="#FB7185" transform="rotate(18 322 145)" />
      <rect x="30" y="150" width="48" height="22" rx="11" fill="#FFFFFF" opacity="0.68" transform="rotate(-18 30 150)" />
      <rect x="30" y="150" width="23" height="22" rx="11" fill="#FBBF24" transform="rotate(-18 30 150)" />
    </template>

    <template v-else-if="variant === 'home'">
      <defs>
        <linearGradient id="home-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#E7EEFF" />
          <stop offset="1" stop-color="#A8B8FF" />
        </linearGradient>
        <linearGradient id="home-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#FFFFFF" />
          <stop offset="1" stop-color="#E7ECFF" />
        </linearGradient>
      </defs>
      <rect width="400" height="250" fill="url(#home-bg)" />
      <circle cx="344" cy="34" r="68" fill="#FFFFFF" opacity="0.32" />
      <circle cx="46" cy="208" r="74" fill="#4338CA" opacity="0.09" />
      <path d="M296 98c13-14 27-14 40 0M306 110c7-7 14-7 21 0M316 122c2-2 5-2 7 0" fill="none" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round" opacity="0.72" />
      <ellipse cx="201" cy="218" rx="114" ry="12" fill="#312E81" opacity="0.14" />
      <rect x="94" y="47" width="212" height="154" rx="28" fill="url(#home-body)" />
      <rect x="108" y="62" width="184" height="124" rx="20" fill="#17224D" />
      <rect x="122" y="78" width="72" height="44" rx="12" fill="#FDE68A" />
      <path d="M146 100h24M158 88v24" stroke="#92400E" stroke-width="5" stroke-linecap="round" />
      <rect x="206" y="78" width="72" height="44" rx="12" fill="#93C5FD" />
      <path d="M242 88v24M230 100h24M234 92l16 16M250 92l-16 16" stroke="#1E3A8A" stroke-width="4" stroke-linecap="round" />
      <rect x="122" y="132" width="72" height="40" rx="12" fill="#C4B5FD" />
      <path d="M140 145v18M158 143v20M176 146v17" stroke="#4C1D95" stroke-width="5" stroke-linecap="round" />
      <rect x="206" y="132" width="72" height="40" rx="12" fill="#6EE7B7" />
      <text x="242" y="158" text-anchor="middle" font-family="system-ui, sans-serif" font-size="17" font-weight="800" fill="#065F46">24.5°</text>
      <path d="M56 116 78 96l22 20M62 112v33h32v-33" fill="none" stroke="#4338CA" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" opacity="0.6" />
    </template>

    <image
      v-else-if="variant === 'nightlight'"
      href="/home/voice-night-light.svg"
      width="400"
      height="250"
    />

    <template v-else-if="variant === 'outdoor'">
      <defs>
        <linearGradient id="outdoor-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#DDF7FF" />
          <stop offset="1" stop-color="#7CC9C2" />
        </linearGradient>
        <linearGradient id="outdoor-panel" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#1D4ED8" />
          <stop offset="1" stop-color="#0F172A" />
        </linearGradient>
      </defs>
      <rect width="400" height="250" fill="url(#outdoor-bg)" />
      <circle cx="68" cy="54" r="36" fill="#FEF3C7" />
      <circle cx="68" cy="54" r="24" fill="#FDE68A" />
      <path d="M0 214c70-43 120-42 190-12 58-31 128-33 210 5v43H0Z" fill="#0F766E" opacity="0.28" />
      <path d="M0 233c86-26 156-21 224 3 53-13 112-13 176 1v13H0Z" fill="#134E4A" opacity="0.33" />
      <ellipse cx="202" cy="229" rx="50" ry="8" fill="#134E4A" opacity="0.25" />
      <rect x="196" y="72" width="9" height="151" rx="4" fill="#475569" />
      <rect x="176" y="93" width="50" height="36" rx="10" fill="#FFFFFF" />
      <rect x="183" y="100" width="36" height="16" rx="5" fill="#12312F" />
      <circle cx="230" cy="111" r="4" fill="#34D399" />
      <g transform="rotate(-16 251 83)">
        <rect x="214" y="63" width="78" height="38" rx="6" fill="url(#outdoor-panel)" />
        <path d="M238 64v36M264 64v36M215 82h76" stroke="#60A5FA" stroke-width="2" opacity="0.56" />
      </g>
      <path d="M250 105v19" stroke="#64748B" stroke-width="5" stroke-linecap="round" />
      <circle cx="180" cy="73" r="9" fill="#FFFFFF" />
      <path d="M180 73 160 57M180 73l22-13M180 73l-10 22" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round" />
      <ellipse cx="158" cy="56" rx="11" ry="7" fill="#E2E8F0" transform="rotate(-30 158 56)" />
      <ellipse cx="204" cy="59" rx="11" ry="7" fill="#E2E8F0" transform="rotate(30 204 59)" />
      <ellipse cx="169" cy="98" rx="9" ry="7" fill="#E2E8F0" transform="rotate(65 169 98)" />
      <path d="M98 108c2 8 12 8 14 0l-7-12-7 12ZM122 132c2 6 9 6 11 0l-5.5-9-5.5 9ZM302 128c2 7 11 7 13 0l-6.5-11-6.5 11Z" fill="#38BDF8" opacity="0.8" />
    </template>

    <template v-else>
      <defs>
        <linearGradient id="audio-bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#FFF3CF" />
          <stop offset="1" stop-color="#F6B85F" />
        </linearGradient>
        <linearGradient id="audio-body" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#334155" />
          <stop offset="1" stop-color="#111827" />
        </linearGradient>
        <radialGradient id="audio-ring" cx="50%" cy="40%" r="70%">
          <stop offset="0" stop-color="#C4B5FD" />
          <stop offset="1" stop-color="#7C3AED" />
        </radialGradient>
      </defs>
      <rect width="400" height="250" fill="url(#audio-bg)" />
      <circle cx="62" cy="48" r="60" fill="#FFFFFF" opacity="0.34" />
      <circle cx="348" cy="210" r="76" fill="#B45309" opacity="0.1" />
      <ellipse cx="200" cy="222" rx="92" ry="12" fill="#78350F" opacity="0.16" />
      <g fill="none" stroke="#FFFFFF" stroke-width="6" stroke-linecap="round" opacity="0.72">
        <path d="M96 91c-15 20-15 48 0 68" />
        <path d="M75 78c-25 29-25 68 0 94" />
        <path d="M304 91c15 20 15 48 0 68" />
        <path d="M325 78c25 29 25 68 0 94" />
      </g>
      <rect x="142" y="62" width="116" height="142" rx="44" fill="url(#audio-body)" />
      <ellipse cx="200" cy="74" rx="48" ry="18" fill="url(#audio-ring)" />
      <ellipse cx="200" cy="75" rx="35" ry="11" fill="#2E1065" opacity="0.6" />
      <g fill="#94A3B8" opacity="0.42">
        <circle cx="174" cy="105" r="3" />
        <circle cx="186" cy="105" r="3" />
        <circle cx="198" cy="105" r="3" />
        <circle cx="210" cy="105" r="3" />
        <circle cx="222" cy="105" r="3" />
        <circle cx="174" cy="116" r="3" />
        <circle cx="186" cy="116" r="3" />
        <circle cx="198" cy="116" r="3" />
        <circle cx="210" cy="116" r="3" />
        <circle cx="222" cy="116" r="3" />
        <circle cx="174" cy="127" r="3" />
        <circle cx="186" cy="127" r="3" />
        <circle cx="198" cy="127" r="3" />
        <circle cx="210" cy="127" r="3" />
        <circle cx="222" cy="127" r="3" />
      </g>
      <rect x="168" y="150" width="64" height="30" rx="12" fill="#0F172A" stroke="#475569" stroke-width="2" />
      <path d="M189 165v-10l10-2v10M189 157l10-2" fill="none" stroke="#A78BFA" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
      <circle cx="213" cy="159" r="5" fill="#A78BFA" />
      <circle cx="200" cy="192" r="5" fill="#FBBF24" />
      <path d="M318 44v27l13 4" fill="none" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" opacity="0.8" />
      <circle cx="309" cy="45" r="9" fill="#FFFFFF" opacity="0.8" />
    </template>
  </svg>
</template>

<style scoped>
.showcase-art {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
