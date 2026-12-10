import * as surveySvc from "../modules/survey/survey.service";
import type {
    SurveyFieldEntity,
    SurveyFormBrief,
    SurveyHistoryResult,
    SurveyRecordEntity,
} from "../../shared/modules/survey/survey.entity";

export type FormInfo = SurveyFormBrief;
export type FieldInfo = SurveyFieldEntity;
export type RecordItem = SurveyRecordEntity;
export type HistoryResult = SurveyHistoryResult;

class TypeformClient {
    /** 简表模块已内置于本系统，无需外部登录即始终就绪 */
    isConfigured(): boolean {
        return true;
    }

    async getForms(): Promise<FormInfo[]> {
        return surveySvc.getFormBriefList();
    }

    async getFormFields(formName: string): Promise<FieldInfo[]> {
        const fields = await surveySvc.getFieldList(formName);
        if (fields.length === 0) throw new Error(`表单「${formName}」不存在或没有字段`);
        return fields;
    }

    async submitField(itemId: string, fieldId: string, fieldValue: string): Promise<void> {
        await surveySvc.recordSubmit({ item_id: itemId, field_id: fieldId, field_value: fieldValue });
    }

    async createFormItem(
        formName: string,
        prefill?: { name?: string },
    ): Promise<{ item_id: string; code: string; field_id: string; fields: FieldInfo[] }> {
        return surveySvc.createFormItem(formName, prefill);
    }

    async getItemRecords(itemId: string, code: string): Promise<HistoryResult> {
        return surveySvc.recordHistory({ id: itemId, code });
    }

    async checkCompletion(
        itemId: string,
        code: string,
        fields: FieldInfo[],
    ): Promise<{ completed: boolean; completedTime?: number }> {
        const data = await this.getItemRecords(itemId, code);
        const records = data.records || [];
        const activeFieldIds = new Set(fields.filter((f) => !f.disabled).map((f) => f.id));
        let filled = 0;
        let latestTime: number | undefined;
        for (const r of records) {
            if (activeFieldIds.has(r.field_id) && String(r.field_value ?? "").trim() !== "") {
                filled++;
                const t = r.update_time || r.create_time || 0;
                if (!latestTime || t > latestTime) latestTime = t;
            }
        }
        return { completed: filled > 0, completedTime: latestTime };
    }

    async getStructuredData(
        itemId: string,
        _code: string,
    ): Promise<Array<{ field_name: string; field_value: string; field_type: string }>> {
        return surveySvc.getStructuredData(itemId);
    }

    async searchByName(
        formName: string,
        name: string,
    ): Promise<Array<{ item_id: string; code: string; name: string; submit_time: number }>> {
        return surveySvc.searchByName(formName, name);
    }

    async getFirstFieldId(formName: string): Promise<string | null> {
        return surveySvc.getFirstFieldId(formName);
    }
}

export async function warmUpFormFieldCache(): Promise<void> {
    // 已内置为本地 SQLite，无需预热远端缓存
}

export const typeformClient = new TypeformClient();
