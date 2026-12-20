import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button } from "./ui/Button.js";
import { Card, CardDescription, CardHeader, CardTitle } from "./ui/Card.js";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  public override state: State = { hasError: false };

  public static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  public override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Unhandled UI error:", error, info.componentStack);
  }

  public override render() {
    if (this.state.hasError) {
      return (
        <div className="ll-container" style={{ paddingTop: 48, paddingBottom: 48 }}>
          <Card>
            <CardHeader>
              <div>
                <CardTitle>Something went wrong</CardTitle>
                <CardDescription>
                  An unexpected rendering error occurred. Your session and data remain safe.
                </CardDescription>
              </div>
              <Button onClick={() => window.location.assign("/")}>Reload LostLoop</Button>
            </CardHeader>
          </Card>
        </div>
      );
    }

    return this.props.children;
  }
}
