export type SurveyFieldType =
    | "text"
    | "email"
    | "password"
    | "number"
    | "month"
    | "date"
    | "time"
    | "color"
    | "file"
    | "checkbox"
    | "checkboxgroup"
    | "select"
    | "mulselect"
    | "textarea"
    | "radio"
    | "notice"
    | "divider";

export interface SurveyTheme {
    style?: "classic" | "default";
    body_bg?: string;
    card_bg?: string;
    bg_image_url?: string;
    banner_url?: string;
    logo_url?: string;
    headline?: string;
    subtitle?: string;
    theme_color?: string;
    title_color?: string;
    desc_color?: string;
    headline_color?: string;
    subtitle_color?: string;
    submit_bg?: string;
    submit_color?: string;
    submit_text?: string;
    show_numbers?: boolean;
}

export interface SurveyRadioEntity {
    id: string;
    field_id: string;
    radio_name: string;
    useful?: boolean;
    default_checked?: boolean;
    has_input?: boolean;
    input_required?: boolean;
    input_placeholder?: string;
    create_time: number;
    update_time: number | null;
    delete_time: number | null;
}

export interface SurveyFieldEntity {
    id: string;
    form_name: string;
    field_name: string;
    field_type: SurveyFieldType;
    required: boolean;
    disabled: boolean;
    comment: string;
    placeholder: string;
    position: number;
    width?: string;
    row_group?: string;
    icon?: string;
    separator_style?: string;
    radios?: SurveyRadioEntity[];
    create_time: number;
    update_time: number | null;
    delete_time: number | null;
}

export interface SurveyNoteEntry {
    id: string;
    content: string;
    author?: string;
    author_email?: string;
    create_time: number;
    mike_sync_status?: "pending" | "synced" | "local";
    mike_note_id?: string;
}

export interface SurveyRecordEntity {
    id: string;
    item_id: string;
    field_id: string;
    field_value: string | number | boolean;
    expire_time?: number;
    note?: string;
    notes?: SurveyNoteEntry[];
    create_time: number;
    update_time: number | null;
    delete_time: number | null;
}

export interface SurveySettingEntity {
    id: string;
    key: string;
    value: any;
    create_time: number;
    update_time: number | null;
    delete_time: number | null;
}

export interface SurveyFormBrief {
    form_name: string;
    records_num: number;
    noted_num?: number;
    last_submit: number;
    first_field_id: string | null;
    field_count: number;
}

export interface SurveyHistoryResult {
    form_name: string;
    form_theme: SurveyTheme | null;
    item_id: string;
    code: string;
    fields: SurveyFieldEntity[];
    records: SurveyRecordEntity[];
}

export interface SurveyGroupedRecord {
    item_id: string;
    code: string;
    submit_time: number;
    note?: string;
    notes?: SurveyNoteEntry[];
    data: SurveyRecordEntity[];
}

export interface MikeWatermarkEntry {
    form_id: string;
    form_name: string;
    count: number;
    last_submit_at: string;
    latest_submit_id: string;
    synced_at: number;
    note_counts: Record<string, number>;
}

export interface MikeSyncFieldInput {
    field_name: string;
    field_type?: SurveyFieldType;
    required?: boolean;
    comment?: string;
    position?: number;
}

export interface MikeSyncNoteInput {
    note_id: string;
    content: string;
    author?: string;
    create_time?: number;
}

export interface MikeSchemaFieldInput {
    field_name: string;
    field_type: SurveyFieldType;
    required?: boolean;
    comment?: string;
    placeholder?: string;
    position?: number;
    options?: string[];
}

export interface MikeSchemaSyncInput {
    form_name: string;
    fields: MikeSchemaFieldInput[];
    subtitle?: string;
}

export interface MikeSchemaSyncResult {
    form_name: string;
    fields_updated: number;
    fields_created: number;
    radios_created: number;
}

export interface PendingMikeNoteItem {
    item_id: string;
    submit_id: string;
    form_id: string;
    form_name: string;
    note_id: string;
    content: string;
    author: string;
    create_time: number;
}

export interface MikeSyncSubmissionInput {
    submit_id: string;
    submit_time: number;
    fields: Array<{ field_name: string; field_value: string }>;
    note_count?: number;
    notes?: MikeSyncNoteInput[];
}

export interface MikeSyncBatchInput {
    mike_form_id: string;
    form_name: string;
    mike_total_count?: number;
    mike_last_submit_at?: string;
    fields?: MikeSyncFieldInput[];
    submissions: MikeSyncSubmissionInput[];
    update_watermark?: boolean;
}

export interface MikeSyncBatchResult {
    form_name: string;
    fields_created: number;
    submissions_total: number;
    submissions_new: number;
    cells_upserted: number;
    notes_added: number;
}
