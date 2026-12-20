// Settings shown on the Settings page. `path` is the key in Immich's system-config.
// An empty value means "leave each drive's own setting as it is".
window.SETTINGS_SCHEMA = [
  {
    title: 'Hardware',
    fields: [
      { path: '@stack.gpu', label: 'Use the NVIDIA GPU', hint: 'AI (faces, smart search) runs on CUDA; videos are converted with NVENC. Applies when a drive is opened.', type: 'bool', required: true },
      { path: 'ffmpeg.accel', label: 'Video hardware encoding', type: 'select', options: [['nvenc', 'NVIDIA NVENC'], ['disabled', 'Off (CPU)']] },
      { path: 'ffmpeg.accelDecode', label: 'Hardware video decoding', type: 'bool' },
    ],
  },
  {
    title: 'Phones',
    fields: [
      { path: '@stack.phoneAlwaysOn', label: 'Keep phone access on while Photo Drives is open', hint: 'Needed for automatic backup from the Immich phone app. Phones on your Wi-Fi can reach the open drive whenever the app runs.', type: 'bool', required: true },
    ],
  },
  {
    title: 'Jobs — how many run at the same time',
    hint: 'Higher is faster but uses more of the computer. Your Ryzen 9 has 32 threads.',
    fields: [
      ['thumbnailGeneration', 'Thumbnails'], ['metadataExtraction', 'Metadata (dates, places)'],
      ['videoConversion', 'Video conversion'], ['smartSearch', 'Smart search (AI)'],
      ['faceDetection', 'Face detection (AI)'], ['library', 'Library scanning'], ['sidecar', 'Sidecar files'],
      ['search', 'Search indexing'], ['migration', 'File migration'], ['backgroundTask', 'Background tasks'],
    ].map(([k, label]) => ({ path: `job.${k}.concurrency`, label, type: 'number', min: 1, max: 32 })),
  },
  {
    title: 'AI / machine learning',
    fields: [
      { path: 'machineLearning.enabled', label: 'Machine learning', type: 'bool' },
      { path: 'machineLearning.clip.enabled', label: 'Smart search', type: 'bool' },
      { path: 'machineLearning.clip.modelName', label: 'Smart search model', hint: 'Bigger models find things better but are slower. Changing it re-processes every photo.', type: 'select',
        options: [['ViT-B-32__openai', 'ViT-B-32 (default, fast)'], ['ViT-B-16-SigLIP2__webli', 'SigLIP2 B-16 (better)'], ['ViT-L-16-SigLIP2-384__webli', 'SigLIP2 L-16 (best, needs GPU)'], ['nllb-clip-base-siglip__v1', 'NLLB SigLIP base (multilingual, fast)'], ['nllb-clip-large-siglip__v1', 'NLLB SigLIP large (multilingual, best)']] },
      { path: 'machineLearning.facialRecognition.enabled', label: 'Face recognition', type: 'bool' },
      { path: 'machineLearning.facialRecognition.modelName', label: 'Face model', type: 'select', options: [['buffalo_l', 'buffalo_l (best)'], ['buffalo_m', 'buffalo_m'], ['buffalo_s', 'buffalo_s (fast)'], ['antelopev2', 'antelopev2']] },
      { path: 'machineLearning.facialRecognition.minFaces', label: 'Photos needed to create a person', type: 'number', min: 1, max: 50 },
      { path: 'machineLearning.facialRecognition.minScore', label: 'Face detection confidence', type: 'number', min: 0.1, max: 1, step: 0.05 },
      { path: 'machineLearning.duplicateDetection.enabled', label: 'Duplicate detection', type: 'bool' },
    ],
  },
  {
    title: 'Video conversion',
    fields: [
      { path: 'ffmpeg.transcode', label: 'Which videos to convert', type: 'select', options: [['required', 'Only those browsers can\'t play (default)'], ['optimal', 'Also very high resolution ones'], ['all', 'All videos'], ['disabled', 'None']] },
      { path: 'ffmpeg.targetVideoCodec', label: 'Video codec', type: 'select', options: [['h264', 'H.264 (most compatible)'], ['hevc', 'HEVC (smaller)']] },
      { path: 'ffmpeg.targetResolution', label: 'Resolution', type: 'select', options: [['original', 'Original'], ['2160', '4K'], ['1440', '1440p'], ['1080', '1080p'], ['720', '720p (default)'], ['480', '480p']] },
      { path: 'ffmpeg.crf', label: 'Quality (lower = better, bigger)', type: 'number', min: 0, max: 51 },
    ],
  },
  {
    title: 'Thumbnails & previews',
    fields: [
      { path: 'image.thumbnail.format', label: 'Thumbnail format', type: 'select', options: [['webp', 'WebP'], ['jpeg', 'JPEG']] },
      { path: 'image.thumbnail.size', label: 'Thumbnail size (px)', type: 'number', min: 100, max: 1000 },
      { path: 'image.preview.size', label: 'Preview size (px)', type: 'number', min: 720, max: 4000 },
      { path: 'image.preview.quality', label: 'Preview quality', type: 'number', min: 1, max: 100 },
      { path: 'image.extractEmbedded', label: 'Use the preview built into RAW files', type: 'bool' },
    ],
  },
  {
    title: 'Backups (saved on each drive)',
    hint: 'The library database is backed up into the drive itself, so a drive can be opened on another computer.',
    fields: [
      { path: 'backup.database.enabled', label: 'Automatic database backup', type: 'bool' },
      { path: 'backup.database.cronExpression', label: 'When', type: 'select', options: [['0 02 * * *', 'Every day at 02:00'], ['0 */6 * * *', 'Every 6 hours'], ['0 02 * * 0', 'Weekly (Sunday)']] },
      { path: 'backup.database.keepLastAmount', label: 'Backups to keep', type: 'number', min: 1, max: 60 },
    ],
  },
  {
    title: 'Trash',
    fields: [
      { path: 'trash.enabled', label: 'Use a trash (deleted photos can be restored)', type: 'bool' },
      { path: 'trash.days', label: 'Days before the trash is emptied', type: 'number', min: 1, max: 365 },
    ],
  },
];
