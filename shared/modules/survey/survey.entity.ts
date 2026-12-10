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

export interface SurveyRecordEntity {
    id: string;
    item_id: string;
    field_id: string;
    field_value: string | number | boolean;
    expire_time?: number;
    note?: string;
    notes?: Array<{
        id: string;
        content: string;
        author?: string;
        author_email?: string;
        create_time: number;
    }>;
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
    data: SurveyRecordEntity[];
}
