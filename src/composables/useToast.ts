import { toast } from 'vue-sonner'

export interface ToastAction {
  label: string
  onClick: () => void
}

export function useToast() {
  return {
    success(message: string, description?: string, action?: ToastAction) {
      return toast.success(message, { description, action })
    },
    error(message: string, description?: string) {
      return toast.error(message, { description })
    },
    info(message: string, description?: string, action?: ToastAction) {
      return toast.info(message, { description, action })
    },
    message(message: string, description?: string) {
      return toast(message, { description })
    },
    dismiss(id?: string | number) {
      toast.dismiss(id)
    },
  }
}

export { toast }
