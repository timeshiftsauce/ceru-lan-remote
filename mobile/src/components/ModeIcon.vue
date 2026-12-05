<script setup>
defineProps({ mode: String })
</script>

<template>
  <svg
    viewBox="0 0 24 24"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    stroke-width="2.3"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path
      v-if="mode === 'shuffle'"
      d="M3 6h2c5 0 7 12 12 12h4m-3-3 3 3-3 3M3 18h2c2 0 3.3-1.8 4.8-4.1M14 7.3C15 6.4 16 6 17 6h4m-3-3 3 3-3 3"
    />
    <g v-else>
      <path d="m16 2 3 3-3 3m3-3H7a4 4 0 0 0-4 4v2m5 11-3-3 3-3m-3 3h12a4 4 0 0 0 4-4v-2" />
      <path v-if="mode === 'single'" d="m10.5 11.5 2-1.5v4.8" />
    </g>
  </svg>
</template>
