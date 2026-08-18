import { Component, signal } from '@angular/core';
import {
  form,
  required,
  email,
  minLength,
  min,
  disabled,
  applyEach,
  FormField,
} from '@angular/forms/signals';
import {
  FormArray,
  FormControl,
  FormGroup,
  FormsModule,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';

interface Item {
  sku: string;
  qty: number;
}

interface Model {
  profile: { firstName: string; lastName: string; email: string; age: number };
  address: { street: string; city: string; zip: string; country: string };
  prefs: { newsletter: boolean; theme: string };
  items: Item[];
}

@Component({
  selector: 'app-root',
  imports: [FormField, ReactiveFormsModule, FormsModule],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly showAdvanced = signal(false);

  protected readonly model = signal<Model>({
    profile: { firstName: '', lastName: '', email: '', age: 0 },
    address: { street: '', city: '', zip: '', country: '' },
    prefs: { newsletter: false, theme: 'dark' },
    items: [
      { sku: '', qty: 0 },
      { sku: 'ABC-1', qty: 2 },
    ],
  });

  protected readonly f = form(this.model, (p) => {
    required(p.profile.firstName);
    required(p.profile.email);
    email(p.profile.email);
    min(p.profile.age, 18);
    minLength(p.address.street, 5);
    required(p.address.city);
    disabled(p.prefs.theme, 'coming soon');
    applyEach(p.items, (item) => {
      required(item.sku);
      min(item.qty, 1);
    });
  });

  // --- reactive forms: nested group, array, multi-select, radio, checkbox group
  protected readonly rf = new FormGroup({
    account: new FormGroup({
      username: new FormControl('', Validators.required),
      email: new FormControl('', [Validators.required, Validators.email]),
      plan: new FormControl(''),
      tags: new FormControl<string[]>([]),
      channels: new FormControl<string[]>([]),
      billing: new FormControl(''),
    }),
    lines: new FormArray([
      new FormGroup({
        code: new FormControl('', Validators.required),
        amount: new FormControl(0),
      }),
    ]),
  });

  // --- template-driven
  protected tdModel = { nickname: '', accepted: false };

  toggle() {
    this.showAdvanced.update((v) => !v);
  }

  addLine() {
    (this.rf.get('lines') as FormArray).push(
      new FormGroup({
        code: new FormControl('', Validators.required),
        amount: new FormControl(0),
      })
    );
  }
}
