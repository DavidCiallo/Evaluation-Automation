import { Button } from "@/client/components/ui/button"
import { Dialog, DialogContent } from "@/client/components/ui/dialog"

interface Prop {
    value: string
    change: (code: string) => void
}

export function CheckModal({ value, change }: Prop) {
    return (
        <Dialog open>
            <DialogContent className="sm:max-w-xs">
                <div className="flex flex-col items-center gap-4">
                    <div className="mt-2 text-center font-bold">请输入 4 位访问验证码</div>
                    <div className="flex gap-2">
                        {new Array(4).fill("").map((_, i) => (
                            <div
                                key={i}
                                className="border-input flex h-10 w-10 items-center justify-center rounded-md border text-lg font-medium"
                            >
                                {value[i] || ""}
                            </div>
                        ))}
                    </div>
                    <div className="flex flex-col gap-2">
                        <div className="flex flex-row gap-1">
                            {new Array(5).fill("").map((_, i) => (
                                <Button key={i} variant="outline" size="icon" onClick={() => change(value + ((i + 1) % 10))}>
                                    {(i + 1) % 10}
                                </Button>
                            ))}
                        </div>
                        <div className="flex flex-row gap-1">
                            {new Array(5).fill("").map((_, i) => (
                                <Button key={i} variant="outline" size="icon" onClick={() => change(value + ((i + 6) % 10))}>
                                    {(i + 6) % 10}
                                </Button>
                            ))}
                        </div>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}
