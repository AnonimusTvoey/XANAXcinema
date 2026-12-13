import { useNavigate } from "react-router-dom";
import { Compass, Home } from "lucide-react";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/StateView";

export function NotFound() {
  const navigate = useNavigate();

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-3xl items-center px-8 py-16">
      <EmptyState
        className="w-full"
        icon={Compass}
        title="Страница не найдена"
        description="Похоже, этот маршрут потерялся между кадрами. Вернитесь на главную или откройте каталог."
        action={
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" onClick={() => navigate("/")}>
              <Home size={13} />
              На главную
            </Button>
            <Button size="sm" variant="soft" onClick={() => navigate("/catalog?type=movie")}>
              Каталог
            </Button>
          </div>
        }
      />
    </div>
  );
}
