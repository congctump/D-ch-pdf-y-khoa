export type SemanticBlockType =
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'paragraph'
  | 'label'
  | 'caption'
  | 'bullet'
  | 'badge'
  | 'toc'
  | 'table_cell'
  | 'header_footer'
  | 'reference_heading'
  | 'reference_entry';

export type TextAlignment = 'left' | 'center' | 'right' | 'justify';

export interface RgbColor {
  r: number; // 0..1
  g: number; // 0..1
  b: number; // 0..1
}

export interface BoundingBox {
  x: number; // PDF pt from left
  y: number; // PDF pt from bottom (PDF coordinate space)
  topY: number; // PDF pt from top (screen-friendly)
  width: number;
  height: number;
}

export interface TextSpan {
  text: string;
  bbox: BoundingBox;
  fontName: string;
  fontSize: number;
  isBold: boolean;
  isItalic: boolean;
  isUnderline: boolean;
  isStrike: boolean;
  color: RgbColor;
  baseline: number; // from bottom in pt
  dir: 'ltr' | 'rtl';
  linkUrl?: string;
}

export interface FontInventoryItem {
  rawName: string;
  cleanName: string;
  isSubset: boolean;
  familyType: 'sans' | 'serif' | 'mono';
  isBold: boolean;
  isItalic: boolean;
  encoding: string;
  targetFontFamily: string;
  isFallback: boolean;
  fallbackReason: string;
  usageCount: number;
}

export interface PageSafeZone {
  left: number;
  right: number;
  top: number;
  bottom: number;
  paddingPctX: number;
  paddingPctY: number;
  sourceMarginDetected: boolean;
}

export interface LinkAnnotationInfo {
  pageNum: number;
  rect: BoundingBox;
  url?: string;
  dest?: unknown;
}

export interface PageInventory {
  pageNum: number;
  width: number; // pt
  height: number; // pt
  safeZone: PageSafeZone;
  spanCount: number;
  blockCount: number;
  imageCount: number;
  linkCount: number;
  referenceImageUrl: string;
  links: LinkAnnotationInfo[];
  imageBoxes?: BoundingBox[];
  needsOcr?: boolean;
  ocrBlockCount?: number;
}

export interface PdfInventoryReport {
  fileName: string;
  fileSize: number;
  pageCount: number;
  metadata: {
    title: string;
    author: string;
    subject: string;
    creator: string;
    producer: string;
  };
  totalSpans: number;
  totalBlocks: number;
  totalImages: number;
  totalLinks: number;
  fontInventory: FontInventoryItem[];
  pages: PageInventory[];
}

export interface LayoutBlock {
  id: string;
  pageNum: number;
  columnIndex: number;
  blockType: SemanticBlockType;
  bbox: BoundingBox;
  safeFrame: BoundingBox;
  inset: { top: number; right: number; bottom: number; left: number };
  bgColor: RgbColor;
  textColor: RgbColor;
  isDarkBg: boolean;
  alignment: TextAlignment;
  sourceFont: string;
  targetFontFamily: 'NotoSans' | 'NotoSerif' | 'JetBrainsMono';
  fontSize: number;
  leading: number;
  targetFontSize: number;
  targetLeading: number;
  isBold: boolean;
  isItalic: boolean;
  isBadge: boolean;
  spans: TextSpan[];
  sourceText: string; // includes **bold** / *italic* markers matching spans
  targetText: string; // translated text with **bold** / *italic* markers
  linkUrls: string[];
  overflowStatus: 'ok' | 'adjusted' | 'overflow';
  adjustments: string[];
  badgeCenterDeltaPt?: number;
  renderedBbox?: BoundingBox;
  ignored?: boolean;
  isTranslated?: boolean;
  fromOcr?: boolean;
  eraseBboxes?: BoundingBox[];
  manualBox?: boolean;
  manualTypography?: boolean;
  manualColor?: boolean;
  drawBoxBg?: boolean;
}

export interface OcrDetectedBlock {
  box2d: [number, number, number, number]; // [ymin, xmin, ymax, xmax] normalized 0..1000
  blockType: SemanticBlockType;
  sourceText: string;
  targetText: string;
  fontSizePt: number;
  isBold: boolean;
  isItalic: boolean;
  alignment: TextAlignment;
}

export interface GlossaryEntry {
  id: string;
  termEn: string;
  termVi: string;
  keepEnglish: boolean;
  locked: boolean;
  category: string;
  notes: string;
}

export interface StyleMappingRule {
  id: string;
  blockType: SemanticBlockType;
  sourceFont: string;
  targetFont: string;
  isFallback: boolean;
  sourceSizePt: number;
  targetSizePt: number;
  sourceLeadingPt: number;
  targetLeadingPt: number;
  alignment: TextAlignment;
  colorHex: string;
  notes: string;
}

export interface BadgeVerificationItem {
  blockId: string;
  text: string;
  centerDeltaPt: number;
  outlinePreserved: boolean;
  bgMatched: boolean;
}

export interface PageVerificationResult {
  pageNum: number;
  pageWidth: number;
  pageHeight: number;
  safeZone: PageSafeZone;
  referenceImageUrl: string;
  outputImageUrl: string;
  totalBlocks: number;
  adjustedBlocks: number;
  overflowErrors: string[];
  badgeChecks: BadgeVerificationItem[];
  textLayerVerified: boolean;
  extractedCharCount: number;
  copiedTextSample: string;
  qaPassed: boolean;
}

export type IntegratedOutputMode = 'both' | 'pdf' | 'html';

export type LayoutWorkflowStage =
  | 'idle'
  | 'inventoring'
  | 'glossary_ready'
  | 'translating'
  | 'typesetting'
  | 'verified';

export type CitationStyleType =
  | 'numbered_bracket'
  | 'numbered_dot'
  | 'author_year'
  | 'doi_pmid_url'
  | 'mixed'
  | 'general';

export interface DetectedReferenceSection {
  id: string;
  title: string;
  pageNum?: number;
  entryCount: number;
  style: CitationStyleType;
  sampleText: string;
}

export interface LayoutAnalysisReport {
  sourceType: 'pdf' | 'html';
  analyzedAt: number;
  scannedPageCount: number;
  hasReferences: boolean;
  referenceSectionCount: number;
  referenceEntryCount: number;
  referencePages: number[];
  detectedStyleLabel: string;
  detectedHeadingTitles: string[];
  specializedFormattingEnabled: boolean;
  detectedSections: DetectedReferenceSection[];
}

export interface LayoutTranslationProject {
  projectId: string;
  createdAt: number;
  sourceFileName: string;
  sourceHash: string;
  domainProfile?: 'medical_science' | 'general';
  integratedOutputMode?: IntegratedOutputMode;
  beautifyStrategy?: 'preserve_layout' | 'clean_editorial';
  batchMode: 'sample' | 'full';
  samplePageLimit: number;
  fontScale?: number;
  processedUpToPage: number;
  stage: LayoutWorkflowStage;
  inventory: PdfInventoryReport;
  layoutAnalysis?: LayoutAnalysisReport;
  blocks: LayoutBlock[];
  glossary: GlossaryEntry[];
  styleMap: StyleMappingRule[];
  pageResults: PageVerificationResult[];
  outputPdfBytes?: Uint8Array;
  outputPdfUrl?: string;
  qaPassed: boolean;
  fontReportNotes: string[];
  discrepancyNotes: string[];
}
